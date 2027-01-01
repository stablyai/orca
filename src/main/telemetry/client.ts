// All main/IPC telemetry shares shutdown → sampling → burst cap → consent → validation → capture ordering. Cap before settings reads to bound renderer flood cost; disable person profiles per capture because the Node SDK lacks an init-time equivalent.

import { randomUUID } from 'node:crypto'
import type { PostHog } from 'posthog-node'
import type * as events from '#shared/telemetry/telemetry-event-classification'
import type { FeatureInteractionId } from '#shared/feature-education/interactions/feature-interaction-catalog'
import type { OptInVia } from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { consumeBurstToken, resetBurstCapsForSession } from './burst-cap'
import { isDesktopProfileTelemetryOwner } from '../startup/profile-startup/desktop-profile-instance-lock'
import { createSidebarChoiceReporter } from './sidebar-choice'
import * as routineCleanup from './routine-cleanup-filter'
import * as sampling from './event-sampling'
import * as openPerformanceSummary from './open-performance-summary'
import * as protectedMilestones from './protected-milestones'
import { bindAgentHookTelemetrySession, syncFirstHookHeardListener } from './agent-hook-telemetry'
import { bindUpdaterTelemetrySession } from './updater-telemetry'
import { experimentCohortProps } from './experiment-cohort-props'
import { getCohortAtEmit } from './cohort-classifier'
import {
  isConsentEnvOverridden,
  resolveConsent,
  recordSharingAtLaunch,
  telemetryWithOptIn
} from './consent'
import * as postHogStart from './posthog-client-start'
import * as transport from './posthog-transport'
import { captureOptOutThenOptOutSdk } from './opt-out-capture'
import { flushAgyAccountResults } from './agy-account-result'
import { flushPickerAccepts, rollUpPickerAccept } from './picker-accept-rollup'
import * as dailyUsage from './daily-usage-rollup'
import * as remote from './remote-outcome-rollup'
import {
  resolveTrackedDashboardActive,
  saveDashboardActiveDay,
  shouldSkipPersistedDashboardActiveDay,
  trackedDashboardActiveDays
} from './agent-dashboard-active-days'
import { commonPropsSchema, validate } from './validator'
import {
  appOpenedEventIdForLaunch,
  createAppOpenedTracker,
  mergeAppOpenedProps,
  observeAppOpenedFlush
} from './signing-provider'
import { setRolloutInstallId } from '../updater/rollout/rollout-flags'
import { createListenerSet } from '#shared/collections/listener-set'

export { appOpenedEventIdForLaunch } from './signing-provider'
export { shouldOptOutSdkAtInit } from './posthog-transport'

// Compile-time feature flag, independent of the build-identity gate — both must be satisfied to transmit.
// NOTE: config/scripts/desktop-build/telemetry-contracts/verify-telemetry-constants.mjs greps `const TELEMETRY_ENABLED = true|false`; keep that shape or update its regex.
const TELEMETRY_ENABLED = true

// Require both CI-injected official build identity and write key; contributor builds fail closed. Vitest bypasses defines and uses globalThis fallbacks.
const BUILD_IDENTITY: 'stable' | 'rc' | null =
  typeof ORCA_BUILD_IDENTITY !== 'undefined'
    ? ORCA_BUILD_IDENTITY
    : ((globalThis as { ORCA_BUILD_IDENTITY?: 'stable' | 'rc' | null }).ORCA_BUILD_IDENTITY ?? null)
const WRITE_KEY: string | null =
  typeof ORCA_POSTHOG_WRITE_KEY !== 'undefined'
    ? ORCA_POSTHOG_WRITE_KEY
    : ((globalThis as { ORCA_POSTHOG_WRITE_KEY?: string | null }).ORCA_POSTHOG_WRITE_KEY ?? null)
const IS_OFFICIAL_BUILD: boolean =
  (BUILD_IDENTITY === 'stable' || BUILD_IDENTITY === 'rc') &&
  typeof WRITE_KEY === 'string' &&
  WRITE_KEY.length > 0

let posthog: PostHog | null = null
let commonProps: events.CommonProps | null = null
let shuttingDown = false
let dailyRows = 0
const observationExpiries: Record<'item' | 'other', number[]> = { item: [], other: [] }
// An accepted opt-out blocks new events at once, even while its save waits for the SDK to load.
let optOutPending = false
let storeRef: Store | null = null
let sidebarChoices: ReturnType<typeof createSidebarChoiceReporter> | undefined
let stopObservingTeamCapabilities: (() => void) | null = null
let stopObservingAppOpenedFlush: (() => void) | null = null
let activeLaunchId: string | null = null
let appOpenedUuid: string | null = null
let appOpenedSkippedForLaunch = false

export type MainTelemetryForwarder = (
  name: events.EventName,
  props: Readonly<Record<string, unknown>>
) => Promise<boolean>

let mainTelemetryForwarder: MainTelemetryForwarder | null = null

/** Backend mode only: forwards main's own events to the backend, which checks consent on arrival. */
export function setMainTelemetryForwarder(forwarder: MainTelemetryForwarder | null): void {
  mainTelemetryForwarder = forwarder
}

export type InitTelemetryOptions = {
  sessionId?: string
  launchId?: string
  desktopCoreOwner?: events.DesktopCoreOwnerTelemetryMark
  isServeMode?: boolean
}

const telemetryAdmissionListeners = createListenerSet()

// Banner resolution gates first app_opened; mark and emit atomically.
const appOpened = createAppOpenedTracker(
  (platformProps) => {
    // Repo count zero identifies the pre-repo cohort.
    const tracked = track('app_opened', { ...getCohortAtEmit(), ...platformProps })
    if (tracked) {
      flushAgyAccountResults()
      flushPickerAccepts(Date.now(), storeRef, track)
      remote.flushRemoteOutcomes()
    }
    return tracked
  },
  () => shuttingDown
)

export function initTelemetry(
  store: Store,
  scheduleStart: postHogStart.StartScheduler,
  options?: InitTelemetryOptions
): void {
  // Retain Store even for contributor builds so opt-out persists.
  storeRef = store
  activeLaunchId = options?.launchId ?? null
  appOpenedUuid = activeLaunchId ? appOpenedEventIdForLaunch(activeLaunchId) : null
  sidebarChoices?.stop()
  sidebarChoices = undefined
  // Rollout cohorts bucket by install whatever telemetry consent says; nothing leaves the machine.
  setRolloutInstallId(store.getSettings().telemetry?.installId ?? null)
  resetBurstCapsForSession()
  dailyRows = observationExpiries.item.length = observationExpiries.other.length = 0
  const isOrdinaryDesktopMain =
    options?.desktopCoreOwner !== 'backend' &&
    options?.desktopCoreOwner !== 'backend_restarted' &&
    options?.isServeMode !== true
  sampling.resetEventSamplingForSession({
    dedupeAgentStarted: isOrdinaryDesktopMain,
    enforceDeliveryRules: isOrdinaryDesktopMain
  })
  routineCleanup.setRoutineCleanupFiltering(isOrdinaryDesktopMain)
  openPerformanceSummary.resetOpenPerformanceSummary()
  shuttingDown = false
  // Reset banner/app-open gating each launch, not once per install.
  appOpened.reset()
  appOpenedSkippedForLaunch = false
  trackedDashboardActiveDays.clear()
  protectedMilestones.bindSession(store, enqueueCapture, isTelemetryEnabled)
  remote.bindRemoteOutcomeSession(store, activeInstallId, track)
  dailyUsage.resetDailyUsageSession()
  bindAgentHookTelemetrySession(store, track, onTelemetryAvailable, isTelemetryEnabled)
  bindUpdaterTelemetrySession(track)
  postHogStart.resetStart()
  stopObservingTeamCapabilities?.()
  stopObservingTeamCapabilities = null
  stopObservingAppOpenedFlush?.()
  stopObservingAppOpenedFlush = null
  recordSharingAtLaunch(store)

  if (!TELEMETRY_ENABLED || !IS_OFFICIAL_BUILD || BUILD_IDENTITY === null || WRITE_KEY === null) {
    return
  }

  const settings = store.getSettings()
  const installId = settings.telemetry?.installId
  if (!installId) {
    // Missing migrated install identity must not transmit an absent distinct_id.
    console.warn('[telemetry] installId missing after migration; skipping transport init')
    return
  }

  commonProps = transport.buildCommonProps(
    installId,
    options?.sessionId ?? randomUUID(),
    BUILD_IDENTITY,
    options?.desktopCoreOwner
  )

  // Official builds only; contributor builds retain the original announcement behavior.
  Object.assign(commonProps, experimentCohortProps(store))

  // Validate singleton common properties once; invalid identity would collapse installs into one subject.
  const parsedCommon = commonPropsSchema.safeParse(commonProps)
  if (!parsedCommon.success) {
    console.warn('[telemetry] common props failed schema validation; skipping transport init')
    commonProps = null
    return
  }

  posthog = null
  stopObservingTeamCapabilities = transport.observeTeamPolicyConsentSync({
    getClient: () => posthog,
    getStore: () => (shuttingDown ? null : storeRef),
    isStartDeferred: postHogStart.isStartDeferred,
    onTelemetryEnabled: () => telemetryAdmissionListeners.notify(),
    onTelemetryDisabled: () => {
      syncFirstHookHeardListener()
      postHogStart.dropHeldEvent('usage_daily')
      dailyUsage.clearPendingDailyUsage(storeRef)
    }
  })
  postHogStart.deferStart(WRITE_KEY, store, scheduleStart, () => void startPostHogClient())
  startOwnedSidebarChoices(false)
  openPerformanceSummary.bindOpenPerformanceSummary(store, isTelemetryEnabled, track)
  if (isOrdinaryDesktopMain) {
    dailyUsage.bindDailyUsageSession(installId)
  }
  telemetryAdmissionListeners.notify()
}

export function startOwnedSidebarChoices(resumeNow = true): void {
  if (sidebarChoices || !storeRef || !commonProps || !isDesktopProfileTelemetryOwner()) {
    return
  }
  sidebarChoices = createSidebarChoiceReporter(
    storeRef,
    track,
    () => isDesktopProfileTelemetryOwner() && isTelemetryEnabled(),
    (resume) => {
      if (resumeNow) {
        resume()
      }
      return onTelemetryAvailable(resume)
    }
  )
}

/** Load the SDK chunk, then claim the deferred start; captures stay held while it loads. */
async function startPostHogClient(): Promise<PostHog | null> {
  if (!posthog && postHogStart.isStartDeferred()) {
    await transport.loadPostHogSdk().catch((err: unknown) => {
      // Terminal for the session: stop holding captures that could never drain.
      postHogStart.resetStart()
      console.warn('[telemetry] PostHog SDK failed to load:', err)
    })
  }
  return ensurePostHogClient()
}

function ensurePostHogClient(): PostHog | null {
  // Without the SDK, keep the start deferred so held captures survive until it loads.
  const start = posthog || !transport.isPostHogSdkLoaded() ? null : postHogStart.takeStart()
  if (!start || !storeRef) {
    return posthog
  }
  try {
    const settings = storeRef.getSettings()
    // Apply consent as it stands now; the live per-event check already gated each held capture.
    posthog = transport.createPostHogClient(start.writeKey, resolveConsent(settings))
    stopObservingAppOpenedFlush?.()
    stopObservingAppOpenedFlush =
      activeLaunchId && appOpenedUuid
        ? observeAppOpenedFlush(
            posthog,
            activeLaunchId,
            appOpenedUuid,
            () => storeRef,
            () => shuttingDown
          )
        : null
    start.held = start.held.filter((m) =>
      optOutPending && (m.event === 'remote_outcomes_daily' || m.event === 'usage_daily')
        ? false
        : m.event !== 'usage_daily' ||
          dailyUsage.canReplayHeldUsageDaily(
            settings,
            m.distinctId,
            commonProps?.install_id,
            m.properties?.usage_day
          )
    )
    postHogStart.replayHeld(posthog, start.held)
  } catch (err) {
    // Callers include opt-out and quit, which must still complete without a client.
    console.warn('[telemetry] PostHog client failed to start or replay held events:', err)
  }
  return posthog
}

export const isTelemetryInitialized = (): boolean => storeRef !== null
export const isRoutineCleanupFilteringActive = (): boolean =>
  !shuttingDown && storeRef !== null && routineCleanup.shouldFilterRoutineCleanupReports()

export const telemetrySettings = (): GlobalSettings['telemetry'] | undefined =>
  storeRef?.getSettings().telemetry

function activeInstallId(): string | null {
  const ready = posthog ? !posthog.optedOut : postHogStart.isStartDeferred()
  const ok = IS_OFFICIAL_BUILD && TELEMETRY_ENABLED && !shuttingDown && !optOutPending && ready
  return ok && storeRef ? (commonProps?.install_id ?? null) : null
}

/** Lets producers avoid preparing usage payloads when transmission is disabled. */
export function isTelemetryEnabled(): boolean {
  return !!activeInstallId() && resolveConsent(storeRef!.getSettings()).effective === 'enabled'
}

export const onTelemetryAvailable = telemetryAdmissionListeners.subscribe

export function recordDailyFeatureInteraction(id: FeatureInteractionId): void {
  const installId = activeInstallId()
  if (!installId || !storeRef || !dailyUsage.isDailyUsageActive()) {
    return
  }
  const settings = storeRef.getSettings()
  if (resolveConsent(settings).effective !== 'enabled') {
    return
  }
  dailyUsage.recordFeatureInteractionUsage(id, settings, installId, Date.now())
}

/** Returns synchronous admission in normal mode, or the backend's real admission promise in backend mode. */
export function trackAndConfirm<N extends events.EventName>(
  name: N,
  props: events.EventProps<N>
): boolean | Promise<boolean> {
  if (!storeRef && mainTelemetryForwarder) {
    return mainTelemetryForwarder(name, props).catch(() => false)
  }
  return track(name, props)
}

type TrackOutcome = 'tracked' | 'daily_suppressed' | 'routine_skipped' | 'dropped'

export function track<N extends events.EventName>(name: N, props: events.EventProps<N>): boolean {
  return trackEvent(name, props) === 'tracked'
}

export function trackAgentStarted(
  props: events.EventProps<'agent_started'>,
  observeDailySuppression = false
): TrackOutcome {
  return trackEvent('agent_started', props, observeDailySuppression)
}

export const trackLegacyJournalRetirement = (
  props: events.EventProps<'legacy_journal_retirement'>
): TrackOutcome => trackEvent('legacy_journal_retirement', props)

function trackRemoteOutcomeObserved(id: string, props: Readonly<Record<string, unknown>>): boolean {
  const key = props && typeof props === 'object' && 'key' in props ? props.key : null
  const bucket = typeof key === 'string' && key.startsWith('bot_item_show_') ? 'item' : 'other'
  const expiries = observationExpiries[bucket]
  if (!remote.inCohort(id) || performance.now() < (expiries.at(-30) ?? 0)) {
    return false
  }
  observationExpiries[bucket] = [...expiries.slice(-29), performance.now() + 60_000]
  const result = isTelemetryEnabled() && validate('remote_outcome_observed', props)
  return Boolean(result && result.ok && remote.rollUpRemoteOutcome(result.props))
}

function trackEvent<N extends events.EventName>(
  name: N,
  props: events.EventProps<N>,
  observeDailySuppression = false
): TrackOutcome {
  if (!storeRef && mainTelemetryForwarder) {
    void mainTelemetryForwarder(name, props).catch(() => false)
    return 'dropped'
  }
  const id = activeInstallId()
  if (!id || !storeRef) {
    return 'dropped'
  }
  if (name === 'remote_outcome_observed') {
    return trackRemoteOutcomeObserved(id, props) ? 'tracked' : 'dropped'
  }
  const now = Date.now()
  const dailyRuleOutcome = dailyUsage.tryRecordDailyRuleEvent(name, props, storeRef, id, now)
  if (dailyRuleOutcome !== null) {
    return dailyRuleOutcome
  }
  const installSampleRate = sampling.telemetryInstallSampleRate(name, props, id)
  const sampleRate =
    installSampleRate ?? sampling.telemetryEventSampleRate(name, props, now, telemetrySettings)
  const sampledOut =
    sampleRate === 0 ||
    (installSampleRate === undefined && sampleRate < 1 && Math.random() >= sampleRate)
  const suppressed = routineCleanup.suppressedTrackOutcome(
    observeDailySuppression,
    name,
    props,
    installSampleRate,
    sampleRate
  )
  // Milestones and daily usage derive from every consented input, so sampling and budgets cannot hide them.
  const milestoneDay = protectedMilestones.observationDay(name)
  const countsDailyUsage = dailyUsage.isCountedUsageEvent(name)
  if (sampledOut && milestoneDay === null && !countsDailyUsage && !suppressed) {
    return 'dropped'
  }

  const dashboardActive = resolveTrackedDashboardActive(name, props, now)
  // Drop repeat observations before they can exhaust the session-wide event budget.
  if (dashboardActive?.alreadyTracked) {
    return 'dropped'
  }

  // Cap floods before expensive live consent reads, including opted-out renderers.
  // usage_daily is main-only and bounded by its persisted daily claim; keep remote_outcomes_daily's 10-row cap independent.
  const withinBudget =
    !sampledOut &&
    (name === 'usage_daily'
      ? true
      : name === 'remote_outcomes_daily'
        ? dailyRows++ < 10
        : consumeBurstToken(name))
  if (!withinBudget && milestoneDay === null && !countsDailyUsage && !suppressed) {
    return 'dropped'
  }

  // Read persisted consent live to respect current preferences/env precedence.
  const settings = storeRef.getSettings()
  const consent = resolveConsent(settings)
  if (consent.effective !== 'enabled') {
    return 'dropped'
  }

  // Validate schemas, exact keys, enums and bounded strings at one entry point.
  const result = validate(name, props)
  if (!result.ok) {
    return 'dropped'
  }
  if (milestoneDay !== null) {
    protectedMilestones.record(name, result.props, settings, milestoneDay)
  }
  if (countsDailyUsage) {
    dailyUsage.recordUsageEvent(name, result.props, settings, id, now)
  }
  if (!withinBudget) {
    return suppressed ?? 'dropped'
  }
  if (
    dashboardActive &&
    shouldSkipPersistedDashboardActiveDay(settings, dashboardActive.surface, dashboardActive.day)
  ) {
    return 'dropped'
  }
  const captureProps =
    name === 'app_opened'
      ? mergeAppOpenedProps(result.props, settings, storeRef.getActivityBarPosition())
      : sampleRate < 1
        ? { ...result.props, sample_rate: sampleRate }
        : result.props

  if (name === 'native_chat_picker_item_accepted') {
    return rollUpPickerAccept(result.props, now, storeRef, track) ? 'tracked' : 'dropped'
  }
  enqueueCapture(name, captureProps)
  sampling.noteTelemetryEventQueued(name, result.props, now, storeRef)
  sidebarChoices?.observe(name, result.props)
  if (dashboardActive) {
    saveDashboardActiveDay(storeRef, settings, dashboardActive.surface, dashboardActive.day)
  }
  return 'tracked'
}

function enqueueCapture(name: events.EventName, props: Readonly<Record<string, unknown>>): void {
  if (!commonProps) {
    throw new Error('telemetry common props missing')
  }
  // Node SDK requires per-capture person-profile suppression.
  const message = {
    distinctId: commonProps.install_id,
    event: name,
    ...(name === 'app_opened' && appOpenedUuid ? { uuid: appOpenedUuid } : {}),
    properties: { ...commonProps, ...props, $process_person_profile: false }
  }
  if (posthog) {
    posthog.capture(message)
  } else {
    postHogStart.holdCapture(message, startPostHogClient)
  }
}

export async function setOptIn(via: OptInVia, optedIn: boolean): Promise<void> {
  if (!storeRef) {
    return
  }
  optOutPending ||= !optedIn
  void (!optedIn && openPerformanceSummary.clearOpenPerformanceSummary())
  void (!optedIn && syncFirstHookHeardListener())
  void (!optedIn && remote.clearRemoteOutcomes())
  void (!optedIn && postHogStart.dropHeldEvent('usage_daily'))
  void (!optedIn && dailyUsage.clearPendingDailyUsage(storeRef))
  try {
    // Start before consent changes: opt-out must flush held events and enqueue its own event first.
    await startPostHogClient()
    // Deep-merge opt-in without clobbering installation identity or cohort.
    const telemetry = telemetryWithOptIn(storeRef.getSettings(), optedIn)
    storeRef.updateSettings({ telemetry }, { notifyListeners: true })
  } finally {
    optOutPending &&= optedIn
  }

  const client = posthog
  if (optedIn) {
    if (client && !isConsentEnvOverridden()) {
      await client.optIn()
    }
    // Settings opt-in also starts an observable session that needs an adoption denominator.
    trackAppOpenedOnce()
    track('telemetry_opted_in', { via })
    telemetryAdmissionListeners.notify()
  } else if (client && !isConsentEnvOverridden()) {
    await captureOptOutThenOptOutSdk(client, shuttingDown ? null : commonProps, via)
  }
}

// Banner dismissal persists silent opt-in: emit app_opened but no consent-change event. Keep distinct surfaces named explicitly.
export async function persistBannerAcknowledgeWithoutEmitting(): Promise<void> {
  if (!storeRef) {
    return
  }
  const settings = storeRef.getSettings()
  storeRef.updateSettings(
    { telemetry: telemetryWithOptIn(settings, true) },
    { notifyListeners: true }
  )
  if (posthog && !isConsentEnvOverridden()) {
    await posthog.optIn()
  }
  // Banner resolution is first app_opened eligibility; re-enable SDK before capture.
  trackAppOpenedOnce()
  telemetryAdmissionListeners.notify()
}

export function trackAppOpenedOnce(): void {
  if (appOpenedSkippedForLaunch) {
    return
  }
  if (
    activeLaunchId &&
    storeRef?.getSettings().telemetry?.appOpenedLastLaunchId === activeLaunchId
  ) {
    appOpenedSkippedForLaunch = true
    flushPickerAccepts(Date.now(), storeRef, track)
    remote.flushRemoteOutcomes()
    return
  }
  appOpened.trackOnce()
}

export async function shutdownTelemetry(): Promise<void> {
  // Flush an in-flight app_opened before the shutdown fence so quit does not drop it or unsent picker counts.
  appOpened.flushPending()
  // Send any pending summaries before closing the door; cleared first so a second quit sends nothing.
  openPerformanceSummary.flushOpenPerformanceSummary()
  remote.flushRemoteOutcomes(true)
  dailyUsage.checkpointDailyUsage(storeRef, { force: true })
  // Fence before flushing so late IPC cannot enqueue.
  shuttingDown = true
  dailyUsage.resetDailyUsageSession()
  sidebarChoices?.stop()
  sidebarChoices = undefined
  dailyRows = observationExpiries.item.length = observationExpiries.other.length = 0
  bindAgentHookTelemetrySession(null)
  bindUpdaterTelemetrySession(null)
  stopObservingTeamCapabilities?.()
  stopObservingTeamCapabilities = null
  const instance = postHogStart.hasSendableHeldCaptures() ? await startPostHogClient() : posthog
  postHogStart.resetStart()
  try {
    // Bound quit delay to two seconds.
    await instance?.shutdown(2_000)
  } catch (err) {
    // Telemetry failure must never prevent quit.
    console.warn('[telemetry] shutdown error (ignored):', err)
  } finally {
    stopObservingAppOpenedFlush?.()
    stopObservingAppOpenedFlush = null
    activeLaunchId = null
    appOpenedUuid = null
    appOpenedSkippedForLaunch = false
  }
}

export function _setStoreForTests(store: Store | null): void {
  storeRef = store
  appOpened.reset()
  appOpenedSkippedForLaunch = false
}
