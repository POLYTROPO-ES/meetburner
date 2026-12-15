import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  applyCountry,
  BACKGROUND_MODES,
  CAMERA_RATIOS,
  CAMERA_SIZES,
  cameraInput,
  countriesByName,
  COUNTER_ELEMENTS,
  CURRENCIES,
  encodeSummary,
  findPreset,
  FONT_IDS,
  formatMoney,
  fromLocalInputValue,
  GRADIENT_DIRECTIONS,
  hasVideoBackground,
  LANGS,
  MAX_OPACITY,
  MAX_RADIUS,
  MAX_ROTATION,
  meetingSnapshot,
  meetingSummary,
  MIN_OPACITY,
  MIN_RADIUS,
  MIN_ROTATION,
  OVERFLOW_MODES,
  participantHourlyRate,
  presetSalary,
  resetStyle,
  resolveTheme,
  SALARY_PRESETS,
  styleFor,
  t,
  THEME_IDS,
  toLocalInputValue,
  totalHourlyRate,
  type BackgroundMode,
  type BackgroundStyle,
  type CountryCode,
  type CounterElement,
  type DisplaySettings,
  type ElementStyle,
  type FontChoice,
  type GradientDirection,
  type Lang,
  type Overflow,
  type Participant,
  type StyleOverride,
  type ThemeId,
} from '@meetburner/core';
import { CounterView } from './CounterView';
import { OverlayEditor } from './OverlayEditor';
import {
  cameraDriverEnsure,
  cameraListSources,
  cameraRegisterDriver,
  cameraUnregisterDriver,
  cameraV4l2Status,
  hasVirtualCamera,
  isLinux,
  isTauri,
  isWindows,
  openCounterWindow,
  shareUrl,
  type CameraSource,
  type DriverStatus,
  type V4l2Status,
} from './platform';
import { useCamera, useDisplay, useLang, useMeeting } from './storage';
import { useCameraSync } from './useCameraSync';
import { useNow } from './useNow';
import { PANE_DEFAULT, PANE_MAX, PANE_MIN, usePaneWidth } from './usePaneWidth';

const DEFAULT_PRESET = 'dev-mid';
const FONT_CHOICES: FontChoice[] = ['theme', ...FONT_IDS];
/** `ElementStyle.scale` is a percentage (ADR-0029): 100 = the size the style ships with. */
const ELEMENT_SCALE_MIN = 50;
const ELEMENT_SCALE_MAX = 250;
const ELEMENT_SCALE_STEP = 5;
const REPO_URL = 'https://github.com/POLYTROPO-ES/meetburner';
const RELEASES_URL = 'https://github.com/POLYTROPO-ES/meetburner/releases/latest';
const SIGNING_POLICY_URL = 'https://github.com/POLYTROPO-ES/meetburner/blob/main/docs/code-signing-policy.md';
const PRIVACY_URL = 'https://meetburner.com/privacy';

export function Setup() {
  const [meeting, setMeeting] = useMeeting();
  const [lang, setLang] = useLang();
  const [display, setDisplay] = useDisplay();
  const [camera, setCamera] = useCamera();
  const [popupBlocked, setPopupBlocked] = useState(false);
  const [sharedLink, setSharedLink] = useState<{ url: string; copied: boolean } | null>(null);
  const [pane, setPane] = usePaneWidth();
  const workspace = useRef<HTMLDivElement>(null);
  const splitting = useRef(false);

  const startSplit = (event: ReactPointerEvent<HTMLDivElement>) => {
    splitting.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const moveSplit = (event: ReactPointerEvent<HTMLDivElement>) => {
    const box = workspace.current;
    if (!splitting.current || !box || box.clientWidth === 0) return;
    setPane((event.clientX - box.getBoundingClientRect().left) / box.clientWidth);
  };
  const endSplit = () => {
    splitting.current = false;
  };
  const keySplit = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.05 : 0.02;
    if (event.key === 'ArrowLeft') setPane(pane - step);
    else if (event.key === 'ArrowRight') setPane(pane + step);
    else if (event.key === 'Home') setPane(PANE_DEFAULT);
    else return;
    event.preventDefault();
  };
  const running = meeting.startAt !== null && meeting.endAt === null;
  const now = useNow(running);
  const locale = lang === 'es' ? 'es-ES' : 'en-US';
  const money = (v: number) => formatMoney(v, meeting.currency, locale);
  const updateDisplay = (patch: Partial<DisplaySettings>) => setDisplay({ ...display, ...patch });
  const updateMirror = (patch: Partial<DisplaySettings['mirror']>) =>
    updateDisplay({ mirror: { ...display.mirror, ...patch } });

  // Customisation is stored per style id (ADR-0029). The controls always show what is in force,
  // and every edit stores a complete override so a touched style keeps all of its values.
  const theme = resolveTheme(display.theme, new Date(now));
  const style = styleFor(display, theme);
  const saveStyle = (next: StyleOverride) =>
    setDisplay({ ...display, styles: { ...display.styles, [display.theme]: next } });
  const updateElement = (element: CounterElement, patch: Partial<ElementStyle>) =>
    saveStyle({ ...style, elements: { ...style.elements, [element]: { ...style.elements[element], ...patch } } });
  const updateBackground = (patch: Partial<BackgroundStyle>) =>
    saveStyle({ ...style, background: { ...style.background, ...patch } });

  const [driver, setDriver] = useState<DriverStatus | null>(null);
  const [driverError, setDriverError] = useState<string | null>(null);
  const [driverUpdated, setDriverUpdated] = useState(false);
  const [v4l2, setV4l2] = useState<V4l2Status | null>(null);
  const [sources, setSources] = useState<CameraSource[]>([]);
  // Windows is live once the driver is registered; Linux once the loopback device exists.
  const cameraReady = isWindows() ? driver?.registered === true : v4l2?.available === true;
  // The camera is live while the app is open, as soon as the backend can publish. With a video
  // background it also runs before that: the setup preview shows the webcam it captures (ADR-0035).
  const cameraError = useCameraSync(
    cameraInput(meeting, display, lang, camera),
    hasVirtualCamera() && (cameraReady || hasVideoBackground(camera)),
  );

  useEffect(() => {
    if (!hasVirtualCamera()) return;
    if (isWindows()) {
      // On start, replace a driver older than the one bundled with this build (ADR-0020).
      void cameraDriverEnsure()
        .then((result) => {
          setDriver(result.status);
          setDriverUpdated(result.updated);
        })
        .catch((error) => setDriverError(String(error)));
    }
    // Physical cameras to overlay are listed by both backends (M7).
    void cameraListSources()
      .then(setSources)
      .catch(() => setSources([]));
    // Linux writes into a v4l2loopback device; without one there is nothing to publish to.
    if (isLinux()) {
      void cameraV4l2Status()
        .then(setV4l2)
        .catch(() => setV4l2({ available: false, device: null }));
    }
  }, []);

  const registerDriver = async () => {
    try {
      setDriver(await cameraRegisterDriver());
      setDriverError(null);
      setDriverUpdated(false);
    } catch (error) {
      setDriverError(String(error));
    }
  };

  const unregisterDriver = async () => {
    try {
      setDriver(await cameraUnregisterDriver());
      setDriverError(null);
      setDriverUpdated(false);
    } catch (error) {
      setDriverError(String(error));
    }
  };

  const driverMessage = driver
    ? driver.registered
      ? driver.installedVersion === null
        ? t(lang, 'cameraDriverRegistered')
        : `${t(lang, 'cameraDriverRegistered')} v${driver.installedVersion}`
      : driver.available
        ? t(lang, 'cameraDriverNotRegistered')
        : t(lang, 'cameraDriverMissing')
    : null;

  const updateParticipant = (id: string, patch: Partial<Participant>) =>
    setMeeting({
      ...meeting,
      participants: meeting.participants.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });

  const addParticipant = () =>
    setMeeting({
      ...meeting,
      participants: [
        ...meeting.participants,
        {
          id: crypto.randomUUID(),
          name: '',
          presetId: DEFAULT_PRESET,
          annualSalary: presetSalary(DEFAULT_PRESET, meeting.country) ?? 0,
        },
      ],
    });

  const start = async () => {
    const startAt = meeting.startAt === null || meeting.endAt !== null ? Date.now() : meeting.startAt;
    setMeeting({ ...meeting, startAt, endAt: null });
    setPopupBlocked(!(await openCounterWindow(t(lang, 'appTitle'))));
  };

  const rate = totalHourlyRate(meeting);
  const summary = meetingSummary(meeting, now);

  const share = async () => {
    if (summary === null) return;
    const url = shareUrl(encodeSummary(summary));
    const copied = await navigator.clipboard?.writeText(url).then(
      () => true,
      () => false,
    );
    setSharedLink({ url, copied: copied === true });
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={28} height={28} />
          <div>
            <h1>{t(lang, 'appTitle')}</h1>
            <p className="tagline">{t(lang, 'tagline')}</p>
          </div>
        </div>
        <div className="header-chips">
          <span className="chip">
            {meeting.participants.length}{' '}
            {t(lang, meeting.participants.length === 1 ? 'personSingular' : 'personPlural')}
          </span>
          <span className="chip">
            {money(rate)}
            {t(lang, 'perHour')}
          </span>
          <span className="chip">{money(rate / 60)} / min</span>
        </div>
        <label className="language">
          {t(lang, 'language')}
          <select value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
            {LANGS.map((l) => (
              <option key={l} value={l}>
                {l.toUpperCase()}
              </option>
            ))}
          </select>
        </label>
        {!isTauri() && (
          <a className="header-download" href={RELEASES_URL} target="_blank" rel="noreferrer">
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              width={16}
              height={16}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M12 3v12" />
              <path d="m7 10 5 5 5-5" />
              <path d="M4 19h16" />
            </svg>
            {t(lang, 'downloads')}
          </a>
        )}
      </header>

      <div
        ref={workspace}
        className="workspace"
        style={{ gridTemplateColumns: `minmax(380px, ${Math.round(pane * 100)}%) 10px minmax(0, 1fr)` }}
      >
        <aside className="side-pane">
          <details className="group" open>
            <summary>{t(lang, 'meeting')}</summary>
            <div className="meeting-grid">
        <label>
          {t(lang, 'country')}
          <select value={meeting.country} onChange={(e) => setMeeting(applyCountry(meeting, e.target.value as CountryCode))}>
            {countriesByName(lang).map((c) => (
              <option key={c.code} value={c.code}>
                {c.name[lang]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t(lang, 'currency')}
          <select value={meeting.currency} onChange={(e) => setMeeting({ ...meeting, currency: e.target.value })}>
            {CURRENCIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          {t(lang, 'hoursPerYear')}
          <input
            type="number"
            min={1}
            value={meeting.hoursPerYear}
            onChange={(e) => setMeeting({ ...meeting, hoursPerYear: e.target.valueAsNumber || 0 })}
          />
        </label>
        <label className="span-2">
          {t(lang, 'startTime')}
          <span className="row">
            <input
              type="datetime-local"
              value={meeting.startAt === null ? '' : toLocalInputValue(meeting.startAt)}
              onChange={(e) => setMeeting({ ...meeting, startAt: fromLocalInputValue(e.target.value), endAt: null })}
            />
            <button type="button" onClick={() => setMeeting({ ...meeting, startAt: Date.now(), endAt: null })}>
              {t(lang, 'now')}
            </button>
          </span>
        </label>
        <div className="field">
          <span>{t(lang, 'employerCostRate')}</span>
          <span className="row">
            <input
              type="checkbox"
              aria-label={t(lang, 'includeEmployerCost')}
              title={t(lang, 'includeEmployerCost')}
              checked={meeting.includeEmployerCost}
              onChange={(e) => setMeeting({ ...meeting, includeEmployerCost: e.target.checked })}
            />
            <input
              type="number"
              aria-label={t(lang, 'employerCostRate')}
              min={0}
              max={100}
              step={0.5}
              disabled={!meeting.includeEmployerCost}
              value={Math.round(meeting.employerCostRate * 1000) / 10}
              onChange={(e) => setMeeting({ ...meeting, employerCostRate: (e.target.valueAsNumber || 0) / 100 })}
            />
          </span>
        </div>
            </div>
          </details>

          <details className="group" open>
            <summary>{t(lang, 'participants')}</summary>
            <div className="group-head">
              <p className="muted">{t(lang, 'salariesAreEstimates')}</p>
              <button type="button" className="ghost" onClick={addParticipant}>
                + {t(lang, 'addParticipant')}
              </button>
            </div>
        <ul className="participants">
          {meeting.participants.map((p) => (
            <li key={p.id} className="participant">
              <input
                aria-label={t(lang, 'name')}
                placeholder={t(lang, 'name')}
                value={p.name}
                onChange={(e) => updateParticipant(p.id, { name: e.target.value })}
              />
              <select
                aria-label={t(lang, 'role')}
                value={p.presetId ?? ''}
                onChange={(e) => {
                  const preset = findPreset(e.target.value || null);
                  updateParticipant(p.id, {
                    presetId: preset?.id ?? null,
                    annualSalary: preset?.annual[meeting.country] ?? p.annualSalary,
                  });
                }}
              >
                <option value="">{t(lang, 'customRole')}</option>
                {SALARY_PRESETS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label[lang]} — {money(s.annual[meeting.country])}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={0}
                step={1000}
                aria-label={t(lang, 'annualSalary')}
                value={p.annualSalary}
                onChange={(e) => updateParticipant(p.id, { presetId: null, annualSalary: e.target.valueAsNumber || 0 })}
              />
              <span className="rate">
                {money(participantHourlyRate(p, meeting))}
                {t(lang, 'perHour')}
              </span>
              <button
                type="button"
                className="ghost"
                aria-label={`${t(lang, 'remove')}: ${p.name || t(lang, 'name')}`}
                title={t(lang, 'remove')}
                onClick={() => setMeeting({ ...meeting, participants: meeting.participants.filter((x) => x.id !== p.id) })}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
          </details>

          <details className="group" open>
            <summary>{t(lang, 'display')}</summary>
            <div className="style-pick-row">
              <label>
                {t(lang, 'style')}
                <select value={display.theme} onChange={(e) => updateDisplay({ theme: e.target.value as ThemeId })}>
                  {THEME_IDS.map((id) => (
                    <option key={id} value={id}>
                      {t(lang, `theme.${id}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t(lang, 'overflow')}
                <select value={display.overflow} onChange={(e) => updateDisplay({ overflow: e.target.value as Overflow })}>
                  {OVERFLOW_MODES.map((m) => (
                    <option key={m} value={m}>
                      {t(lang, `overflow.${m}`)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => setDisplay(resetStyle(display))}
                disabled={display.styles[display.theme] === undefined}
              >
                {t(lang, 'styleReset')}
              </button>
            </div>
            <div className="style-groups">
          <div className="style-table">
            <div className="style-row style-head" aria-hidden="true">
              <span>{t(lang, 'styleElements')}</span>
              <span>{t(lang, 'styleVisible')}</span>
              <span>{t(lang, 'styleFont')}</span>
              <span>{t(lang, 'styleSize')}</span>
              <span>{t(lang, 'styleColor')}</span>
            </div>
            {COUNTER_ELEMENTS.map((element) => {
              const elementStyle = style.elements[element];
              const name = t(lang, `element.${element}`);
              // The colour input cannot be empty: show the preset colour until one is picked.
              const presetColor = element === 'cost' ? theme.accent : theme.muted;
              return (
                <div key={element} className="style-row">
                  <span className="style-name">{name}</span>
                  <input
                    type="checkbox"
                    aria-label={`${t(lang, 'styleVisible')}: ${name}`}
                    checked={elementStyle.visible}
                    onChange={(e) => updateElement(element, { visible: e.target.checked })}
                  />
                  <select
                    aria-label={`${t(lang, 'styleFont')}: ${name}`}
                    value={elementStyle.font}
                    onChange={(e) => updateElement(element, { font: e.target.value as FontChoice })}
                  >
                    {FONT_CHOICES.map((f) => (
                      <option key={f} value={f}>
                        {t(lang, `font.${f}`)}
                      </option>
                    ))}
                  </select>
                  <span className="style-size">
                    <input
                      type="range"
                      aria-label={`${t(lang, 'styleSize')}: ${name}`}
                      aria-valuetext={`${elementStyle.scale}%`}
                      min={ELEMENT_SCALE_MIN}
                      max={ELEMENT_SCALE_MAX}
                      step={ELEMENT_SCALE_STEP}
                      value={elementStyle.scale}
                      onChange={(e) => updateElement(element, { scale: e.target.valueAsNumber })}
                    />
                    <span className="style-value">{elementStyle.scale}%</span>
                  </span>
                  <span className="style-color">
                    <input
                      type="color"
                      aria-label={`${t(lang, 'styleColor')}: ${name}`}
                      value={elementStyle.color ?? presetColor}
                      onChange={(e) => updateElement(element, { color: e.target.value })}
                    />
                    <button
                      type="button"
                      className="ghost"
                      aria-label={`${t(lang, 'styleReset')}: ${name}`}
                      title={`${t(lang, 'styleReset')}: ${name}`}
                      disabled={elementStyle.color === null}
                      onClick={() => updateElement(element, { color: null })}
                    >
                      ×
                    </button>
                  </span>
                </div>
              );
            })}
          </div>
          <div className="style-table">
            <div className="style-row style-bg">
              <span className="style-name">{t(lang, 'styleBackground')}</span>
              <select
                className="bg-mode"
                aria-label={t(lang, 'styleBackground')}
                value={style.background.mode}
                onChange={(e) => updateBackground({ mode: e.target.value as BackgroundMode })}
              >
                {BACKGROUND_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {t(lang, `bg.mode.${mode}`)}
                  </option>
                ))}
              </select>
              {style.background.mode === 'gradient' ? (
                <select
                  aria-label={t(lang, 'bg.direction')}
                  title={t(lang, 'bg.direction')}
                  value={style.background.direction}
                  onChange={(e) => updateBackground({ direction: e.target.value as GradientDirection })}
                >
                  {GRADIENT_DIRECTIONS.map((direction) => (
                    <option key={direction} value={direction}>
                      {t(lang, `bg.${direction}`)}
                    </option>
                  ))}
                </select>
              ) : (
                <span />
              )}
              <span className="style-color">
                <input
                  type="color"
                  aria-label={t(lang, 'bg.color')}
                  title={t(lang, 'bg.color')}
                  value={style.background.color}
                  onChange={(e) => updateBackground({ color: e.target.value })}
                />
                {style.background.mode === 'gradient' && (
                  <input
                    type="color"
                    aria-label={t(lang, 'bg.colorAlt')}
                    title={t(lang, 'bg.colorAlt')}
                    value={style.background.colorAlt}
                    onChange={(e) => updateBackground({ colorAlt: e.target.value })}
                  />
                )}
              </span>
            </div>
            <div className="style-sliders">
              <label>
                {t(lang, 'bg.opacity')} ({style.background.opacity}%)
                <input
                  type="range"
                  min={MIN_OPACITY}
                  max={MAX_OPACITY}
                  step={5}
                  value={style.background.opacity}
                  onChange={(e) => updateBackground({ opacity: e.target.valueAsNumber })}
                />
              </label>
              <label>
                {t(lang, 'bg.radius')} ({style.background.radius}px)
                <input
                  type="range"
                  min={MIN_RADIUS}
                  max={MAX_RADIUS}
                  step={1}
                  value={style.background.radius}
                  onChange={(e) => updateBackground({ radius: e.target.valueAsNumber })}
                />
              </label>
              <label>
                {t(lang, 'styleRotation')} ({style.rotation}°)
                <input
                  type="range"
                  aria-label={t(lang, 'styleRotation')}
                  min={MIN_ROTATION}
                  max={MAX_ROTATION}
                  step={1}
                  value={style.rotation}
                  onChange={(e) => saveStyle({ ...style, rotation: e.target.valueAsNumber })}
                />
              </label>
            </div>
          </div>
        </div>
          </details>
        </aside>

        <div
          className="splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label={t(lang, 'splitter')}
          aria-valuemin={Math.round(PANE_MIN * 100)}
          aria-valuemax={Math.round(PANE_MAX * 100)}
          aria-valuenow={Math.round(pane * 100)}
          tabIndex={0}
          onPointerDown={startSplit}
          onPointerMove={moveSplit}
          onPointerUp={endSplit}
          onPointerCancel={endSplit}
          onKeyDown={keySplit}
        />

        <section className="preview-pane">
          {hasVirtualCamera() && (
            <div className="mode-switch" role="radiogroup" aria-label={t(lang, 'modeLabel')}>
              <label className="checkbox">
                <input
                  type="radio"
                  name="counter-mode"
                  checked={!camera.video}
                  onChange={() => setCamera({ ...camera, video: false })}
                />
                {t(lang, 'modeOnlyCounter')}
              </label>
              <label className="checkbox">
                <input
                  type="radio"
                  name="counter-mode"
                  checked={camera.video}
                  onChange={() => setCamera({ ...camera, video: true })}
                />
                {t(lang, 'modeVideo')}
              </label>
            </div>
          )}
          {hasVirtualCamera() ? (
            <OverlayEditor
              display={display}
              camera={camera}
              meeting={meeting}
              snapshot={meetingSnapshot(meeting, now)}
              lang={lang}
              now={now}
              rotation={style.rotation}
              onRect={(overlay) => updateDisplay({ overlay })}
              onRotation={(rotation) => saveStyle({ ...style, rotation })}
            />
          ) : (
            <figure className="preview">
              <figcaption className="muted">{t(lang, 'preview')}</figcaption>
              <div className="stage-fit">
                <CounterView
                  meeting={meeting}
                  snapshot={meetingSnapshot(meeting, now)}
                  display={display}
                  lang={lang}
                  now={now}
                  embedded
                />
              </div>
            </figure>
          )}
          {hasVirtualCamera() && (
            <div className="camera-panel">
              <div className="camera-fields">
                {camera.video && (
                  <label>
                    {t(lang, 'cameraSource')}
                    <select
                      value={camera.source ?? ''}
                      onChange={(e) => {
                        const source = e.target.value === '' ? null : e.target.value;
                        setCamera({ ...camera, source });
                      }}
                    >
                      <option value="">{t(lang, 'cameraSourceNone')}</option>
                      {sources.map((source) => (
                        <option key={source.id} value={source.id}>
                          {source.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {t(lang, 'cameraResolution')}
                  <select
                    value={`${camera.width}x${camera.height}`}
                    onChange={(e) => {
                      const [width, height] = e.target.value.split('x').map(Number);
                      setCamera({ ...camera, width, height });
                    }}
                  >
                    {CAMERA_RATIOS.map((ratio) => (
                      <optgroup key={ratio} label={ratio}>
                        {CAMERA_SIZES.filter((size) => size.ratio === ratio).map((size) => (
                          <option key={`${size.width}x${size.height}`} value={`${size.width}x${size.height}`}>
                            {size.width}×{size.height}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                {camera.video && (
                  <div className="field" role="group" aria-label={t(lang, 'mirrorCameraTitle')}>
                    <span>{t(lang, 'mirrorCameraTitle')}</span>
                    <span className="row">
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          aria-label={`${t(lang, 'mirrorHorizontal')}: ${t(lang, 'mirrorSource')}`}
                          checked={display.mirror.sourceH}
                          onChange={(e) => updateMirror({ sourceH: e.target.checked })}
                        />
                        {t(lang, 'axisHorizontal')}
                      </label>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          aria-label={`${t(lang, 'mirrorVertical')}: ${t(lang, 'mirrorSource')}`}
                          checked={display.mirror.sourceV}
                          onChange={(e) => updateMirror({ sourceV: e.target.checked })}
                        />
                        {t(lang, 'axisVertical')}
                      </label>
                    </span>
                  </div>
                )}
                <div className="field" role="group" aria-label={t(lang, 'mirrorCardTitle')}>
                  <span>{t(lang, 'mirrorCardTitle')}</span>
                  <span className="row">
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        aria-label={`${t(lang, 'mirrorHorizontal')}: ${t(lang, 'mirrorOverlay')}`}
                        checked={display.mirror.overlayH}
                        onChange={(e) => updateMirror({ overlayH: e.target.checked })}
                      />
                      {t(lang, 'axisHorizontal')}
                    </label>
                    <label className="checkbox">
                      <input
                        type="checkbox"
                        aria-label={`${t(lang, 'mirrorVertical')}: ${t(lang, 'mirrorOverlay')}`}
                        checked={display.mirror.overlayV}
                        onChange={(e) => updateMirror({ overlayV: e.target.checked })}
                      />
                      {t(lang, 'axisVertical')}
                    </label>
                  </span>
                </div>
              </div>
              {isWindows() && (
                <div className="row camera-driver">
                  <button
                    type="button"
                    onClick={registerDriver}
                    disabled={driver === null || driver.registered || !driver.available}
                  >
                    {t(lang, 'cameraRegister')}
                  </button>
                  <button
                    type="button"
                    onClick={unregisterDriver}
                    disabled={driver === null || !driver.registered}
                  >
                    {t(lang, 'cameraUnregister')}
                  </button>
                  {driverMessage && <span className="muted">{driverMessage}</span>}
                  {driverUpdated && <span className="muted">{t(lang, 'cameraDriverUpdated')}</span>}
                  {driverError && <span className="camera-error">{driverError}</span>}
                </div>
              )}
              {isLinux() && v4l2 !== null && !v4l2.available && (
                <>
                  <p>{t(lang, 'cameraLinuxMissing')}</p>
                  <code className="camera-command">
                    sudo modprobe v4l2loopback exclusive_caps=1 card_label="MeetBurner Camera"
                  </code>
                </>
              )}
              {isLinux() && v4l2?.available && (
                <p className="muted">
                  {t(lang, 'cameraLinuxReady')} <code>{v4l2.device}</code>
                </p>
              )}
              {cameraError && <p className="camera-error">{cameraError}</p>}
              <details className="camera-help">
                <summary>{t(lang, 'cameraHelp')}</summary>
                {camera.video && <p className="muted">{t(lang, 'cameraSourceHint')}</p>}
                <p className="muted">{t(lang, 'cameraResolutionHint')}</p>
                <p className="muted">{t(lang, 'cameraLiveHint')}</p>
                {isWindows() && driver?.registered && <p className="muted">{t(lang, 'cameraAlwaysOn')}</p>}
                {isLinux() && <p className="muted">{t(lang, 'cameraLinuxSetup')}</p>}
              </details>
            </div>
          )}
        </section>
      </div>

      <footer className="app-footer">
        <div className="row">
          {meeting.participants.length === 0 && (
            <p className="muted">{t(lang, 'noParticipants')}</p>
          )}
          <button type="button" className="primary" disabled={meeting.participants.length === 0} onClick={start}>
            {running ? t(lang, 'openCounter') : t(lang, 'start')}
          </button>
          {running && (
            <button type="button" onClick={() => setMeeting({ ...meeting, endAt: Date.now() })}>
              {t(lang, 'stop')}
            </button>
          )}
          {summary !== null && (
            <button type="button" onClick={share}>
              {t(lang, 'shareCost')}
            </button>
          )}
          {meeting.startAt !== null && (
            <button type="button" className="ghost" onClick={() => setMeeting({ ...meeting, startAt: null, endAt: null })}>
              {t(lang, 'reset')}
            </button>
          )}
        </div>
        {sharedLink && (
          <p className="share-link">
            <input readOnly aria-label={t(lang, 'shareCost')} value={sharedLink.url} onFocus={(e) => e.target.select()} />
            {sharedLink.copied && <span className="muted">{t(lang, 'linkCopied')}</span>}
          </p>
        )}
        {popupBlocked && (
          <p className="muted">
            {t(lang, 'popupBlocked')} <a href="#/counter">{t(lang, 'openCounter')}</a>
          </p>
        )}
        {!isTauri() && (
          <div className="footer-links">
            <p className="muted">
              <a href={REPO_URL} target="_blank" rel="noreferrer">
                {t(lang, 'sourceCode')}
              </a>
              {' · '}
              <a href={RELEASES_URL} target="_blank" rel="noreferrer">
                {t(lang, 'downloads')}
              </a>
              {' · '}
              <a href={SIGNING_POLICY_URL} target="_blank" rel="noreferrer">
                {t(lang, 'codeSigningPolicy')}
              </a>
              {' · '}
              <a href={PRIVACY_URL} target="_blank" rel="noreferrer">
                {t(lang, 'privacy')}
              </a>
            </p>
            <p className="muted">{t(lang, 'codeSigningPolicyNote')}</p>
          </div>
        )}
      </footer>
    </div>
  );
}
