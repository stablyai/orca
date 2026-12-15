import { daemonDiedRespawnMessage } from '../../launch/daemon-exit-record'
import { getLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { rebindLocalProviderListeners } from '../../../ipc/pty/provider/listener-lifecycle'
import {
  isStartupDiagnosticsEnabled,
  logStartupDiagnostic
} from '../../../startup/diagnostics/startup-diagnostics'
import { checkDaemonHealth } from '../../health/daemon-health'
import {
  collectPinnedDaemonVersions,
  recheckPinnedDaemonVersions
} from '../../executable-host/windows/daemon-host-pinned-versions'
import { pruneOldDaemonHosts } from '../../executable-host/windows/daemon-host-prune'
import {
  cleanupFailedDaemonAdoption,
  releaseDaemonAdoptionLease,
  takeDaemonAdoptionLeaseRelease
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
import {
  attributeNextDaemonReplacement,
  createOutOfProcessLauncher,
  type DaemonLaunchPolicy
} from '../../launch/daemon-out-of-process-launcher'
import type { DaemonClient } from '../../transport/client/daemon-client'
import type { DaemonProvider } from './daemon-provider-routing'
import { installDaemonProvider } from './daemon-provider-state'
import {
  getFullDaemonShutdownSeq,
  registerActiveStartupSpawner,
  rememberAbandonedDaemonSpawner
} from './daemon-provider-lazy-init'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { trackDaemonAdopted } from '../../observability/daemon-adoption-telemetry-event'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { trackDaemonRetired } from '../../observability/daemon-lifecycle-event'
import { getMacDaemonTccAttributionHealth } from '../../permissions/daemon-tcc-attribution'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonRespawnReason } from '../adapter/daemon-pty-adapter-options'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { isDaemonRestartInFlight } from './daemon-restart-state'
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
  shouldInstall?: () => boolean
  shouldKillOnAbort?: () => boolean
}

export async function initDaemonPtyProvider(
  signal?: AbortSignal,
  options: InitDaemonPtyProviderOptions = {}
): Promise<void> {
  const startShutdownSeq = getFullDaemonShutdownSeq()
  const isInstallCanceled = (): boolean =>
    Boolean(signal?.aborted) ||
    options.shouldInstall?.() === false ||
    getFullDaemonShutdownSeq() !== startShutdownSeq
  const shouldKillOnCancel = (): boolean =>
    signal?.reason === 'shutdown-kill' ||
    options.shouldKillOnAbort?.() === true ||
    getFullDaemonShutdownSeq() !== startShutdownSeq
  const finishCanceledStartup = async (
    newSpawner: DaemonSpawner,
    adapterToDisconnect: { disconnectOnly: () => Promise<void> }
  ): Promise<void> => {
    releaseDaemonAdoptionLease(newSpawner.getHandle())
    await adapterToDisconnect.disconnectOnly().catch(() => {})
    if (shouldKillOnCancel()) {
      await newSpawner.shutdown().catch(() => {})
    } else {
      rememberAbandonedDaemonSpawner(newSpawner)
    }
  }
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
    launcher: createOutOfProcessLauncher(runtimeDir, { ...options, signal }),
    staleDaemonRecycleVersion: resolveStaleDaemonRecycleVersion()
  })
  const unregisterActiveSpawner = registerActiveStartupSpawner(newSpawner)

  // Publish the spawner and adapter together after initialization succeeds.
  let info: Awaited<ReturnType<DaemonSpawner['ensureRunning']>>
  try {
    info = await newSpawner.ensureRunning()
  } catch (error) {
    unregisterActiveSpawner()
    throw error
  }
  // Reclaim superseded hosts after every adoption or spawn, retaining current and live-pinned versions.
  void pruneOldDaemonHosts(collectPinnedDaemonVersions(runtimeDir), () =>
    recheckPinnedDaemonVersions(runtimeDir)
  )
  const launchMode = newSpawner.getHandle()?.mode
  const quarantine = newSpawner.getHandle()?.quarantine
  logDaemonMilestone('daemon-current-ready')
  if (isInstallCanceled()) {
    // Fallback PTYs may already exist; release the late daemon lease without replacing their provider.
    const abortedStartupAdapter = new DaemonPtyAdapter({
      socketPath: info.socketPath,
      tokenPath: info.tokenPath,
      pidPath: getDaemonPidPath(runtimeDir),
      profileScope: runtimeDir,
      runtimeDir
    })
    await finishCanceledStartup(newSpawner, abortedStartupAdapter)
    unregisterActiveSpawner()
    return
  }

  const newAdapter = new DaemonPtyAdapter({
    socketPath: info.socketPath,
    tokenPath: info.tokenPath,
    pidPath: getDaemonPidPath(runtimeDir),
    profileScope: runtimeDir,
    runtimeDir,
    packagedAppVersion: newSpawner.staleDaemonRecycleVersion,
    historyPath: getHistoryDir(),
    respawn: async (reason: DaemonRespawnReason) => {
      // A wedged daemon can look dead here; launch reports the proven replacement cause after recovery.
      if (reason === 'daemon_died') {
        console.warn(daemonDiedRespawnMessage())
        // Synthetic exits during manual restart must not enter the crash bucket.
        if (!isDaemonRestartInFlight()) {
          trackDaemonRetired('died_respawn')
        }
      } else {
        // Must reach the launcher below without an await in between; see the consume site.
        attributeNextDaemonReplacement(reason)
      }
      newSpawner.resetHandle()
      await newSpawner.ensureRunning()
      return takeDaemonAdoptionLeaseRelease(newSpawner.getHandle())
    }
  })
  let legacyAdapters: DaemonPtyAdapter[] = []
  const retained = new Set<DaemonClient>()
  let routedAdapter: DaemonProvider = newAdapter
  try {
    // Overlap temporary and permanent leases so adoption never leaves a gap.
    await newAdapter.establishLifecycleLease()
    releaseDaemonAdoptionLease(newSpawner.getHandle())
    if (isInstallCanceled()) {
      retained.forEach((client) => client.disconnect())
      await finishCanceledStartup(newSpawner, newAdapter)
      unregisterActiveSpawner()
      return
    }
    // A daemon kept at launch (busy, or not handed over) is replaced once it drains.
    newAdapter.watchStaleBundleDaemon()

    // Adopt older daemons (handing over v69+ Rust-backed sessions into current); newer protocols only hold their tabs.
    const { socketPath, tokenPath } = info
    const current = { socketPath, tokenPath, protocolVersion: PROTOCOL_VERSION }
    const [discoveredLegacyAdapters] = await Promise.all([
      createLegacyDaemonAdapters(runtimeDir, undefined, current, retained),
      discoverNewerProtocolHolds(runtimeDir)
    ])
    legacyAdapters = discoveredLegacyAdapters
    const onLegacyRetainedForChats = (adapter: DaemonPtyAdapter) =>
      adoptRetainedRelay(runtimeDir, retained, adapter)
    routedAdapter =
      launchMode === 'degraded-new-pty-fallback'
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
      retained.forEach((client) => client.disconnect())
      // Recheck right before install; release uninstalled leases without killing live sessions.
      await finishCanceledStartup(newSpawner, routedAdapter)
      unregisterActiveSpawner()
      return
    }
  } catch (error) {
    retained.forEach((client) => client.disconnect())
    unregisterActiveSpawner()
    try {
      await cleanupFailedDaemonAdoption(newSpawner, newAdapter, legacyAdapters)
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Daemon adoption and cleanup both failed')
    }
    throw error
  }
  installDaemonProvider(newSpawner, routedAdapter, retained)
  unregisterActiveSpawner()
  installSeveredDaemonController(createSeveredDaemonController())
  if (quarantine !== 'host-image-severed') {
    clearSeveredDaemon()
  }
  // The first window can register listeners before init finishes; bind them to the installed provider.
  rebindLocalProviderListeners()
  logDaemonMilestone('daemon-init-done', {
    legacyAdapters: legacyAdapters.length
  })
  if (process.platform === 'darwin' && newSpawner.getHandle()?.adopted) {
    void reportDaemonAdoption(runtimeDir, info.socketPath, info.tokenPath, newAdapter)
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
