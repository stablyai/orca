import { isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import * as listeners from '../../../providers/pty/local-provider-listeners'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { getDaemonRuntimeDirPath } from '../../launch/daemon-launch-paths'
import { adoptRetainedRelay, createLegacyDaemonAdapters } from '../routing/daemon-legacy-adapters'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { findUnaskedOlderDaemonProtocols } from '../routing/daemon-unlisted-session'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import * as routing from './daemon-provider-routing'
import * as state from './daemon-provider-state'
import { isDaemonRestartInFlight } from './daemon-restart-state'

let rescanGeneration = 0
let inFlightRescan: Promise<routing.DaemonProvider | null> | null = null
const upgradedProviders = new WeakMap<IPtyProvider, routing.DaemonProvider>()

export const getUnaskedDaemonRescanGeneration = (): number => rescanGeneration

/** Maps a local provider captured before a concurrent rescan to the active provider that replaced it. */
export function resolveRescannedDaemonProvider(p: IPtyProvider): routing.DaemonProvider | null {
  const current = state.getDaemonProvider()
  return current && (current === p || upgradedProviders.get(p) === current) ? current : null
}

/** Rescans unasked older daemon protocols and adopts reachable ones into the installed local provider. */
export function adoptUnaskedOlderDaemons(p: IPtyProvider): Promise<routing.DaemonProvider | null> {
  const current = state.getDaemonProvider()
  if (!current || current !== p) {
    return Promise.resolve(resolveRescannedDaemonProvider(p))
  }
  return (inFlightRescan ??= runOlderDaemonRescan(current).finally(() => {
    inFlightRescan = null
  }))
}

async function runOlderDaemonRescan(
  start: routing.DaemonProvider
): Promise<routing.DaemonProvider | null> {
  const [epoch, shutdownSeq] = [state.getDaemonLifecycleEpoch(), state.getFullDaemonShutdownSeq()]
  const isStale = (): boolean =>
    isHostStoppingOrShuttingDown() ||
    isDaemonRestartInFlight() ||
    state.getDaemonProvider() !== start ||
    state.getDaemonLifecycleEpoch() !== epoch ||
    state.getFullDaemonShutdownSeq() !== shutdownSeq ||
    (start instanceof DaemonPtyRouter && start.retirement.admissionClosed)
  try {
    const asked = new Set([
      ...routing.getAllDaemonAdapters(start).map((a) => a.protocolVersion),
      ...state.chatOnlyDaemonProtocols()
    ])
    const dir = getDaemonRuntimeDirPath()
    const candidates = isStale() ? [] : await findUnaskedOlderDaemonProtocols(dir, asked)
    if (candidates.length === 0 || isStale()) {
      return null
    }
    const found = await createLegacyDaemonAdapters(dir, undefined, undefined, undefined, candidates)
    const missed = candidates.filter((v) => !found.some((a) => a.protocolVersion === v))
    if (missed.length > 0) {
      console.warn(`[daemon] Older daemon rescan missed: ${missed.map((v) => `v${v}`).join(', ')}`)
    }
    if (found.length === 0 || isStale()) {
      await Promise.allSettled(found.map((a) => a.disconnectOnly()))
      return null
    }
    if (start instanceof DegradedDaemonPtyProvider) {
      if ((await start.adoptLegacyAdapters(found)).length === 0) {
        return null
      }
      rescanGeneration += 1
      if (!isStale()) {
        listeners.rebindLocalProviderListeners()
      }
      return start
    }
    const legacy = routing.getLegacyDaemonAdapters(start).filter((a) => !a.hasRetiredForIdle())
    let installed = false
    const pendingRetained: typeof found = []
    const router = new DaemonPtyRouter({
      current: routing.getCurrentDaemonAdapter(start),
      legacy: [...legacy, ...found],
      deferLegacyRetirement: true,
      onLegacyRetainedForChats: (a) => {
        if (installed) {
          adoptRetainedRelay(dir, state.getRetainedRelayClients(), a)
        } else if (found.includes(a)) {
          pendingRetained.push(a)
        }
      }
    })
    const discovered = await router.discoverLegacySessions()
    if (!discovered || isStale()) {
      if (!discovered && !isStale()) {
        console.warn('[daemon] Older daemon rescan skipped: incomplete session discovery')
      }
      router.disposeRouterOnly()
      const kept = routing.getAllDaemonAdapters(start)
      kept.forEach((a) =>
        a.shareSessionListingWith?.(() => [...routing.getAllDaemonAdapters(start)])
      )
      await Promise.allSettled(found.map((a) => a.disconnectOnly()))
      return null
    }
    listeners.unbindLocalProviderListeners()
    routing.disposeProviderSubscriptionsOnly(start)
    state.replaceDaemonProvider(router)
    installed = true
    for (const a of pendingRetained) {
      adoptRetainedRelay(dir, state.getRetainedRelayClients(), a)
    }
    upgradedProviders.set(start, router)
    rescanGeneration += 1
    listeners.rebindLocalProviderListeners()
    router.enableLegacyRetirement()
    return router
  } catch (error) {
    console.warn('[daemon] Older daemon rescan failed:', error)
    return null
  }
}
