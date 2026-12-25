import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { rebindLocalProviderListeners } from '../../../ipc/pty/provider/listener-lifecycle'
import {
  isStartupDiagnosticsEnabled,
  logStartupDiagnostic
} from '../../../startup/diagnostics/startup-diagnostics'
import { getHostDaemonLaunchSignal } from '../../../startup/quit/host-shutdown-state'
import { checkDaemonHealth } from '../../health/daemon-health'
import {
  collectPinnedDaemonVersions,
  recheckPinnedDaemonVersions
} from '../../executable-host/windows/daemon-host-pinned-versions'
import { pruneOldDaemonHosts } from '../../executable-host/windows/daemon-host-prune'
import {
  cleanupFailedDaemonAdoption,
  releaseDaemonAdoptionLease
} from '../../launch/daemon-endpoint-adoption'
import {
  adoptRetainedRelay,
  connectRetainedRelays,
  createLegacyDaemonAdapters
} from '../routing/daemon-legacy-adapters'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  discoverNewerProtocolHolds,
  isHoldingForNewerProtocolDaemon
} from '../routing/daemon-newer-protocol-hold'
import {
  getDaemonHistoryDir as getHistoryDir,
  getDaemonRuntimeDir as getRuntimeDir,
  resolveStaleDaemonRecycleVersion
} from '../../launch/daemon-launch-paths'
import { createOutOfProcessLauncher } from '../../launch/daemon-out-of-process-launcher'
import type { DaemonLaunchPolicy } from '../../launch/daemon-spawner-types'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { disposeProviderSubscriptionsOnly, type DaemonProvider } from './daemon-provider-routing'
import { installDaemonProvider } from './daemon-provider-state'
import {
  getFullDaemonShutdownSeq,
  registerActiveStartupSpawner,
  rememberAbandonedDaemonSpawner
} from './daemon-provider-lazy-init'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { reportAdoptedDaemonRuntimes } from '../../observability/daemon-runtime-health'
import { trackDaemonAdopted } from '../../observability/daemon-adoption-telemetry-event'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getMacDaemonTccAttributionHealth } from '../../permissions/daemon-tcc-attribution'
import {
  createCurrentDaemonAdapter,
  noteDaemonIncarnationLeasedAtInit
} from './daemon-current-adapter'
import {
  adoptOlderDaemonsAfter,
  mayAdoptOlderDaemonsAfter
} from './daemon-older-generation-adoption'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { isDaemonRestartInFlight, isElevatedDaemonRestartInFlight } from './daemon-restart-state'
import { requireFreshDaemonLaunch } from './daemon-provider-deferred-restart'
import { DaemonSpawner, getDaemonPidPath } from '../../launch/daemon-spawner'
import { clearSeveredDaemon, installSeveredDaemonController } from './daemon-host-image-state'
import {
  createSeveredDaemonController,
  hasSeveredDaemonBeenReplaced
} from './daemon-severed-restart'

// Use in-process timestamps: daemon init overlaps window loading and harness stderr can arrive late.
function logDaemonMilestone(event: string, details: Record<string, unknown> = {}): void {
  if (isStartupDiagnosticsEnabled()) {
    logStartupDiagnostic(event, {
      t: Math.round(performance.now()),
      ...details
    })
  }
}

export type InitDaemonPtyProviderOptions = DaemonLaunchPolicy & {
  manualRestart?: boolean
  shouldInstall?: () => boolean
  shouldKillOnAbort?: () => boolean
  onCommitted?: () => void
  /** Opts into serving live older daemons alone when the current one fails to start; gets that failure. */
  onOnlyOlderDaemonsAdopted?: (error: unknown) => void
}

export async function initDaemonPtyProvider(
  signal?: AbortSignal,
  options: InitDaemonPtyProviderOptions = {}
): Promise<void> {
  const startShutdownSeq = getFullDaemonShutdownSeq()
  const launchSignal = getHostDaemonLaunchSignal()
  const isInstallCanceled = (): boolean =>
    Boolean(signal?.aborted) ||
    options.shouldInstall?.() === false ||
    getFullDaemonShutdownSeq() !== startShutdownSeq
  const shouldKillOnCancel = (): boolean =>
    signal?.reason === 'shutdown-kill' ||
    options.shouldKillOnAbort?.() === true ||
    getFullDaemonShutdownSeq() !== startShutdownSeq
  logDaemonMilestone('daemon-init-start')
  // Exercise startup-gate timeout by making daemon init deterministically outlast it.
  const e2eInitDelayMs = Number(process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS)
  if (Number.isFinite(e2eInitDelayMs) && e2eInitDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, e2eInitDelayMs))
  }
  if (isInstallCanceled()) {
    return
  }
  const runtimeDir = getRuntimeDir()

  const newSpawner = new DaemonSpawner({
    runtimeDir,
    launcher: createOutOfProcessLauncher(runtimeDir, {
      ...options,
      isRestartInFlight: isDaemonRestartInFlight
    }),
    staleDaemonRecycleVersion: resolveStaleDaemonRecycleVersion()
  })
  const unregisterActiveSpawner = registerActiveStartupSpawner(newSpawner)

  const retained = new Set<DaemonClient>()
  let newAdapter: DaemonPtyAdapter | null = null
  let legacyAdapters: DaemonPtyAdapter[] = []
  let routedAdapter: DaemonProvider | undefined
  let currentReady = false
  let committed = false
  let startFailure: { error: unknown } | null = null
  try {
    const info = await newSpawner.ensureRunning(signal, options.manualRestart ? null : undefined)
    // Reclaim superseded hosts after every adoption or spawn, retaining current and live-pinned versions.
    void pruneOldDaemonHosts(collectPinnedDaemonVersions(runtimeDir), () =>
      recheckPinnedDaemonVersions(runtimeDir)
    )
    const handle = newSpawner.getHandle()
    const quarantine = handle?.quarantine
    logDaemonMilestone('daemon-current-ready')
    if (isInstallCanceled()) {
      return
    }

    newAdapter = createCurrentDaemonAdapter(newSpawner, info, runtimeDir, getHistoryDir())
    noteDaemonIncarnationLeasedAtInit(newSpawner, handle?.observedIdentity)
    // Overlap temporary and permanent leases so adoption never leaves a gap.
    await newAdapter.establishLifecycleLease()
    currentReady = true
    releaseDaemonAdoptionLease(newSpawner.getHandle())
    if (isInstallCanceled()) {
      return
    }
    // A daemon kept at launch (busy, or not handed over) is replaced once it drains.
    newAdapter.watchStaleBundleDaemon()

    // Adopt older daemons (handing over v69+ Rust-backed sessions into current); newer protocols only hold their tabs.
    const { socketPath, tokenPath } = info
    const current = {
      socketPath,
      tokenPath,
      protocolVersion: PROTOCOL_VERSION,
      onInheritedSessions: () => {
        if (handle) {
          handle.inheritedSessions = true
        }
      }
    }
    const [legacy, holds] = await Promise.allSettled([
      createLegacyDaemonAdapters(runtimeDir, undefined, current, retained),
      discoverNewerProtocolHolds(runtimeDir)
    ])
    if (legacy.status === 'rejected') {
      throw legacy.reason
    }
    legacyAdapters = legacy.value
    if (holds.status === 'rejected') {
      throw holds.reason
    }
    const onLegacyRetainedForChats = (adapter: DaemonPtyAdapter) =>
      adoptRetainedRelay(runtimeDir, retained, adapter)
    // An elevated restart must adopt the incumbent for teardown without routing new shells to it.
    const replacingIncumbent =
      options.manualRestart && handle?.adopted && isElevatedDaemonRestartInFlight()
    routedAdapter =
      handle?.mode === 'degraded-new-pty-fallback' || replacingIncumbent
        ? new DegradedDaemonPtyProvider({
            current: newAdapter,
            legacy: legacyAdapters,
            onLegacyRetainedForChats,
            fallback: getLocalPtyProvider(),
            // A severed daemon can pass health checks; require a new incarnation before routing fresh terminals.
            probeCurrentDaemonSpawn: async () =>
              (quarantine !== 'host-image-severed' ||
                hasSeveredDaemonBeenReplaced(getDaemonPidPath(runtimeDir))) &&
              (await checkDaemonHealth(info.socketPath, info.tokenPath)) === 'healthy'
          })
        : legacyAdapters.length > 0 || isHoldingForNewerProtocolDaemon()
          ? new DaemonPtyRouter({
              current: newAdapter,
              legacy: legacyAdapters,
              onLegacyRetainedForChats
            })
          : newAdapter
    if (routedAdapter instanceof DegradedDaemonPtyProvider) {
      // Discover existing daemon sessions so fresh terminals can use the local fallback.
      await routedAdapter.discoverDaemonSessions()
    } else if (routedAdapter instanceof DaemonPtyRouter) {
      await routedAdapter.discoverLegacySessions()
    }
    await connectRetainedRelays(runtimeDir, retained)
    if (isInstallCanceled()) {
      return
    }
    if (options.manualRestart && !(routedAdapter instanceof DegradedDaemonPtyProvider)) {
      // A healthy incumbent can keep serving its sessions, but cannot satisfy a fresh restart.
      const nonce =
        handle?.adopted || handle?.inheritedSessions
          ? newAdapter.getDaemonIdentity()?.launchNonce
          : requireFreshDaemonLaunch(handle)
      if (!nonce) {
        throw new Error('Could not verify the terminal daemon identity')
      }
      await newAdapter.assertRestartHealth(nonce)
      if (isInstallCanceled()) {
        return
      }
    }
    installDaemonProvider(newSpawner, routedAdapter, retained)
    committed = true
    options.onCommitted?.()
    installSeveredDaemonController(createSeveredDaemonController())
    if (quarantine !== 'host-image-severed') {
      clearSeveredDaemon()
    }
    // The first window can register listeners before init finishes; bind them to the installed provider.
    rebindLocalProviderListeners()
    logDaemonMilestone('daemon-init-done', {
      legacyAdapters: legacyAdapters.length
    })
    void reportAdoptedDaemonRuntimes(
      [newAdapter, ...legacyAdapters].map((adapter) => adapter.getDaemonIdentity())
    )
    if (process.platform === 'darwin' && newSpawner.getHandle()?.adopted) {
      void reportDaemonAdoption(runtimeDir, info.socketPath, info.tokenPath, newAdapter)
    }
  } catch (error) {
    if (currentReady || !mayAdoptOlderDaemonsAfter(error, launchSignal, options)) {
      throw error
    }
    startFailure = { error }
  } finally {
    unregisterActiveSpawner()
    if (!committed) {
      retained.forEach((client) => client.disconnect())
      if (routedAdapter) {
        disposeProviderSubscriptionsOnly(routedAdapter)
      }
      try {
        if (newAdapter) {
          await cleanupFailedDaemonAdoption(newSpawner, newAdapter, legacyAdapters)
        } else {
          releaseDaemonAdoptionLease(newSpawner.getHandle())
        }
      } finally {
        if (shouldKillOnCancel()) {
          await newSpawner.shutdown({ ownedOnly: true }).catch(() => {})
        } else {
          rememberAbandonedDaemonSpawner(newSpawner)
        }
      }
    }
  }
  if (startFailure) {
    await adoptOlderDaemonsAfter(startFailure.error, newSpawner, runtimeDir, isInstallCanceled)
    options.onOnlyOlderDaemonsAdopted?.(startFailure.error)
  }
}

// Adoption measurements must neither delay nor fail startup.
async function reportDaemonAdoption(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  adapter: DaemonPtyAdapter
): Promise<void> {
  try {
    const [tccAttribution, liveSessionCount] = await Promise.all([
      getMacDaemonTccAttributionHealth(runtimeDir, socketPath, tokenPath),
      adapter.listSessions().then(
        (sessions) => sessions.length,
        () => null
      )
    ])
    await trackDaemonAdopted(
      readDaemonPidRecord(getDaemonPidPath(runtimeDir)),
      tccAttribution,
      liveSessionCount
    )
  } catch {
    // Measurement failure must not affect the installed provider.
  }
}
