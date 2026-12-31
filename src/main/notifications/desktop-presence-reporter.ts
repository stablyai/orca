import {
  DESKTOP_PRESENCE_REPORT_INTERVAL_MS,
  NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY
} from '#shared/app-lifecycle/presence/desktop-client-presence'
import { getRuntimeEnvironmentStatusSnapshots } from '../runtime/environments/connections/runtime-environment-request-connections'
import {
  listReadySharedControlSockets,
  type ReadySharedControlSocket
} from '../runtime/environments/connections/runtime-environment-shared-control-answers'
import { getSystemPowerState } from '../power/system-power-lifecycle'
import { RECOVERY_WINDOW_MS, startDesktopPresenceSampling } from './desktop-away-state'

const REPORT_TIMEOUT_MS = 10_000

type Sent = { socket: string; away: boolean; at: number }

export type DesktopPresenceReporterDeps = {
  readAway: (recentInputSeconds?: number) => boolean | undefined
  listTargets: (capability: string) => ReadySharedControlSocket[]
  now?: () => number
  onReportFailed?: () => void
}

/** Report desktop presence so headless hosts can honor phones’ away-only policy. */
export type DesktopPresenceReporter = {
  tick(): void
  setForcedAway(forced: boolean): void
}

export function createDesktopPresenceReporter(
  deps: DesktopPresenceReporterDeps
): DesktopPresenceReporter {
  const now = deps.now ?? Date.now
  // Keepalives count time asleep. Clock corrections must not shorten the recovery hold.
  const recoveryNow = deps.now ?? (() => performance.now())
  const sent = new Map<string, Sent>()
  let forcedAwayAt: number | undefined
  const tick = (): void => {
    const targets = deps.listTargets(NOTIFICATIONS_DESKTOP_PRESENCE_RUNTIME_CAPABILITY)
    if (targets.length === 0) {
      sent.clear()
      return
    }
    const at = now()
    // Only fresh input on an awake desktop can stand in for a missed unlock or resume.
    const away =
      getSystemPowerState() === 'suspended' ||
      (forcedAwayAt !== undefined && recoveryNow() - forcedAwayAt < RECOVERY_WINDOW_MS) ||
      deps.readAway(forcedAwayAt === undefined ? undefined : RECOVERY_WINDOW_MS / 1000) !== false
    if (!away) {
      forcedAwayAt = undefined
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
      // Refused reports wait for keepalive; unsent reports retry next tick.
      void target
        .request('notifications.reportDesktopPresence', { away }, REPORT_TIMEOUT_MS)
        .catch(() => {
          if (sent.get(target.environmentId) === entry) {
            sent.delete(target.environmentId)
            deps.onReportFailed?.()
          }
        })
    }
  }
  return {
    tick,
    setForcedAway: (forced) => {
      forcedAwayAt = forced ? recoveryNow() : undefined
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
    subscribePowerEvents: (handlers: {
      away: () => void
      back: () => void
      tick: () => void
    }) => () => void
    onSample: () => void
  }
): () => void {
  const reporter = createDesktopPresenceReporter(deps)
  const stopSampling = startDesktopPresenceSampling(() => {
    reporter.tick()
    deps.onSample()
  })
  const unsubscribe = deps.subscribePowerEvents({
    tick: reporter.tick,
    away: () => reporter.setForcedAway(true),
    back: () => reporter.setForcedAway(false)
  })
  return () => {
    stopSampling()
    unsubscribe()
  }
}
