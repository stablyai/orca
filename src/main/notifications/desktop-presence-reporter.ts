import {
  DESKTOP_PRESENCE_REPORT_INTERVAL_MS,
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY
} from '../../shared/app-lifecycle/presence/desktop-client-presence'
import { getRuntimeEnvironmentStatusSnapshots } from '../ipc/runtime-environments/connections/runtime-environment-request-connections'
import {
  listReadySharedControlSockets,
  type ReadySharedControlSocket
} from '../ipc/runtime-environments/connections/runtime-environment-shared-control-answers'
import { getSystemPowerState } from '../power/system-power-lifecycle'

const SAMPLE_INTERVAL_MS = 5_000
// Wayland reports zero idle for five seconds. Leave two sampling intervals after that.
const RECOVERY_WINDOW_MS = 3 * SAMPLE_INTERVAL_MS
const REPORT_TIMEOUT_MS = 10_000
const PERMANENT_REFUSAL_CODES = new Set(['method_not_found', 'forbidden', 'unauthorized'])

type Sent = { socket: string; away: boolean; at: number }

export type DesktopPresenceReporterDeps = {
  readAway: (recentInputSeconds?: number) => boolean | undefined
  readIdleSeconds?: () => number | undefined
  listTargets: (capability: string) => ReadySharedControlSocket[]
  now?: () => number
  platform?: NodeJS.Platform
}

/** Report desktop presence so headless hosts can honor phones’ away-only policy. */
export type DesktopPresenceReporter = {
  tick(): void
  /** Latched across ticks, so a sample between suspend and sleep cannot report present. */
  setSuspended(suspended: boolean): void
  /** Latched across ticks while screen is locked; self-heals if unlock-screen is missed. */
  setLocked(locked: boolean): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function shouldKeepSentReport(response: unknown): boolean {
  if (!isRecord(response)) {
    return false
  }
  if (response.ok === true) {
    return isRecord(response.result) && response.result.recorded === true
  }
  if (response.ok === false && isRecord(response.error)) {
    return (
      typeof response.error.code === 'string' && PERMANENT_REFUSAL_CODES.has(response.error.code)
    )
  }
  return false
}

export function createDesktopPresenceReporter(
  deps: DesktopPresenceReporterDeps
): DesktopPresenceReporter {
  const now = deps.now ?? Date.now
  // Keepalives count time asleep. Clock corrections must not shorten the recovery hold.
  const recoveryNow = deps.now ?? (() => performance.now())
  const platform = deps.platform ?? process.platform
  const sent = new Map<string, Sent>()
  let suspended = false
  let lockedAt: number | null = null
  let lockedIdleSeconds: number | undefined
  let lastIdleSample: { idle: number; at: number } | undefined
  let sawInputSinceLock = false

  const clearLock = (): void => {
    lockedAt = null
    lockedIdleSeconds = undefined
    lastIdleSample = undefined
    sawInputSinceLock = false
  }

  const tick = (): void => {
    const targets = deps.listTargets(NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY)
    if (targets.length === 0) {
      sent.clear()
      return
    }
    const at = now()
    const systemSuspended = suspended || getSystemPowerState() === 'suspended'
    let away = true
    if (!systemSuspended) {
      const recoveryAt = recoveryNow()
      const lockElapsedMs = lockedAt === null ? 0 : recoveryAt - lockedAt
      const lockGraceMs =
        platform === 'darwin' || platform === 'win32' ? SAMPLE_INTERVAL_MS : RECOVERY_WINDOW_MS
      // macOS/Windows report 'locked' explicitly; past grace, 15s recent input keeps 'unknown' states away.
      const recentInputSeconds =
        lockedAt !== null && lockElapsedMs >= lockGraceMs ? RECOVERY_WINDOW_MS / 1000 : undefined
      // Sample before checking latches so a wedged lock-screen can self-heal once the OS reports active.
      const sampledAway = deps.readAway(recentInputSeconds)
      if (lockedAt !== null) {
        if (lockElapsedMs < 0) {
          lockedAt = recoveryAt
          lastIdleSample = undefined
        } else if (platform === 'darwin' || platform === 'win32') {
          if (sampledAway === false && lockElapsedMs >= lockGraceMs) {
            clearLock()
          }
        } else {
          const idle = deps.readIdleSeconds?.()
          if (idle !== undefined) {
            const idleDropped = lockedIdleSeconds !== undefined && idle < lockedIdleSeconds
            // Idle rising less than elapsed seconds proves input reset the counter between samples.
            const idleResetBetweenSamples =
              sampledAway === false &&
              lastIdleSample !== undefined &&
              idle > lastIdleSample.idle &&
              idle < lastIdleSample.idle + Math.floor((recoveryAt - lastIdleSample.at) / 1000)
            if (sampledAway === false && (idleDropped || idleResetBetweenSamples)) {
              sawInputSinceLock = true
            }
            if (sampledAway === false && lockElapsedMs >= lockGraceMs && sawInputSinceLock) {
              clearLock()
            } else {
              if (lockedIdleSeconds === undefined || idle > lockedIdleSeconds) {
                lockedIdleSeconds = idle
              }
              lastIdleSample = { idle, at: recoveryAt }
            }
          }
        }
      }
      // Unknown presence must not silence a phone.
      away = lockedAt !== null || sampledAway !== false
    }
    const live = new Set(targets.map((target) => target.environmentId))
    for (const environmentId of sent.keys()) {
      if (!live.has(environmentId)) {
        sent.delete(environmentId)
      }
    }
    for (const target of targets) {
      const last = sent.get(target.environmentId)
      if (
        last &&
        last.socket === target.socket &&
        last.away === away &&
        at >= last.at &&
        at - last.at < DESKTOP_PRESENCE_REPORT_INTERVAL_MS
      ) {
        continue
      }
      const entry = { socket: target.socket, away, at }
      sent.set(target.environmentId, entry)
      const clearEntry = (): void => {
        if (sent.get(target.environmentId) === entry) {
          sent.delete(target.environmentId)
        }
      }
      // Permanent refusals wait for keepalive; unrecorded, transient, or unsent reports retry next tick.
      void target
        .request('notifications.reportDesktopPresence', { away }, REPORT_TIMEOUT_MS)
        .then((response) => {
          if (!shouldKeepSentReport(response)) {
            clearEntry()
          }
        }, clearEntry)
    }
  }
  return {
    tick,
    setSuspended: (nextSuspended) => {
      suspended = nextSuspended
      tick()
    },
    setLocked: (locked) => {
      if (locked) {
        if (lockedAt === null) {
          const recoveryAt = recoveryNow()
          lockedAt = recoveryAt
          lockedIdleSeconds = deps.readIdleSeconds?.()
          lastIdleSample =
            lockedIdleSeconds === undefined
              ? undefined
              : { idle: lockedIdleSeconds, at: recoveryAt }
          sawInputSinceLock = false
        }
      } else {
        clearLock()
      }
      tick()
    }
  }
}

export function listCapableSharedControlSockets(capability: string): ReadySharedControlSocket[] {
  const ready = listReadySharedControlSockets()
  if (ready.length === 0) {
    return ready
  }
  const capable = new Set(
    getRuntimeEnvironmentStatusSnapshots()
      .filter((snapshot) => snapshot.status?.capabilities?.includes(capability))
      .map((snapshot) => snapshot.environmentId)
  )
  return ready.filter((target) => capable.has(target.environmentId))
}

export function startDesktopPresenceReporter(
  deps: DesktopPresenceReporterDeps & {
    /** Hold away through sleep/lock until resume/unlock. */
    subscribePowerEvents: (handlers: {
      onSuspend: () => void
      onResume: () => void
      onLock: () => void
      onUnlock: () => void
    }) => () => void
    subscribeReady?: (onReady: () => void) => () => void
    onSample: () => void
  }
): () => void {
  const reporter = createDesktopPresenceReporter(deps)
  const timer = setInterval(() => {
    reporter.tick()
    deps.onSample()
  }, SAMPLE_INTERVAL_MS)
  timer.unref?.()
  const unsubscribePower = deps.subscribePowerEvents({
    onSuspend: () => reporter.setSuspended(true),
    onResume: () => reporter.setSuspended(false),
    onLock: () => reporter.setLocked(true),
    onUnlock: () => reporter.setLocked(false)
  })
  const unsubscribeReady = deps.subscribeReady?.(() => reporter.tick())
  reporter.tick()
  return () => {
    clearInterval(timer)
    unsubscribePower()
    unsubscribeReady?.()
  }
}
