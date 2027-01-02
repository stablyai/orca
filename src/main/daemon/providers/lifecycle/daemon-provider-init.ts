import { getLocalPtyProvider } from '../../../providers/pty/registry'
import { rebindLocalProviderListeners } from '../../../providers/pty/local-provider-listeners'
import {
  isStartupDiagnosticsEnabled,
  logStartupDiagnostic
} from '../../../diagnostics/startup-diagnostics'
import { getHostDaemonLaunchSignal } from '../../../host/host-shutdown-state'
import { checkDaemonHealth } from '../../health/daemon-health'
import { relayRuntimeDirFor } from '../../endpoint/publication/daemon-runtime-dir'
import { loadDaemonSocketBindRefusal } from '../../endpoint/publication/daemon-unix-socket-path'
import {
  collectPinnedDaemonVersions,
  recheckPinnedDaemonVersions
} from '../../executable-host/windows/daemon-host-pinned-versions'
import { pruneOldDaemonHosts } from '../../executable-host/windows/daemon-host-prune'
import { releaseDaemonAdoptionLease } from '../../launch/daemon-endpoint-adoption'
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
import { legacyDaemonMayStillRun } from '../../launch/daemon-legacy-process-liveness'
import type { DaemonLaunchPolicy, DaemonProcessHandle } from '../../launch/daemon-spawner-types'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { discoverRoutedSessions, type DaemonProvider } from './daemon-provider-routing'
import { installDaemonProvider } from './daemon-provider-state'
import { getFullDaemonShutdownSeq, registerActiveStartupSpawner } from './daemon-provider-lazy-init'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { shutdownDegradedFallbackSessions } from '../routing/degraded-daemon-fallback-shutdown'
import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { reportAdoptedDaemonRuntimes } from '../../observability/daemon-runtime-health'
import {
  beginDaemonStart,
  noteDaemonStartStage
} from '../../observability/daemon-start-failure-event'
import { trackDaemonAdopted } from '../../observability/daemon-adoption-telemetry-event'
import { readDaemonPidRecord } from '../../endpoint/identity/daemon-endpoint-incarnation'
import { getMacDaemonTccAttributionHealth } from '../../permissions/daemon-tcc-attribution'
import {
  createCurrentDaemonAdapter,
  noteDaemonIncarnationLeasedAtInit
} from './daemon-current-adapter'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import { isDaemonRestartInFlight, isElevatedDaemonRestartInFlight } from './daemon-restart-state'
import {
  mayAdoptOlderDaemonsAfter,
  releaseUninstalledDaemons,
  startErrorBehind
} from './daemon-failed-init'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import { requireDaemonLaunchNonce } from './daemon-restart-teardown'
import { clearSilentDaemon } from '../../launch/silent-daemon'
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
  reconnectPreserved?: boolean
  manualRestart?: boolean
  onDemand?: boolean
  restartOwner?: DaemonEndpointIdentity
  shouldInstall?: () => boolean
  shouldKillOnAbort?: () => boolean
  onCommitted?: () => void
  /** Opts into serving live older daemons alone when the current one fails to start; gets that failure. */
  onOnlyOlderDaemonsAdopted?: (error: unknown) => void
}

function followRestoredLocalSessions(provider: DaemonProvider): void {
  if (
    provider instanceof DegradedDaemonPtyProvider &&
    provider.fallback instanceof LocalPtyProvider
  ) {
    provider.followLocalSessions(provider.fallback)
  }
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
  beginDaemonStart(options.onDemand === true)
  // Exercise startup-gate timeout by making daemon init deterministically outlast it.
  const e2eInitDelayMs = Number(process.env.ORCA_E2E_DAEMON_INIT_DELAY_MS)
  if (Number.isFinite(e2eInitDelayMs) && e2eInitDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, e2eInitDelayMs))
  }
  if (isInstallCanceled()) {
    return
  }
  const runtimeDir = getRuntimeDir()
  // An earlier launch may have moved a socket; learn that before resolving any path.
  await Promise.all([runtimeDir, relayRuntimeDirFor(runtimeDir)].map(loadDaemonSocketBindRefusal))
  if (isInstallCanceled()) {
    return
  }
  clearSilentDaemon()

  let committed = false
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
  let startFailure: { error: unknown } | null = null
  try {
    let endpoint = newSpawner.endpoint
    const historyDir = getHistoryDir()
    let handle: DaemonProcessHandle | null = null
    try {
      noteDaemonStartStage('find_running')
      // The launch can move the socket, so read the path it settled on.
      endpoint = await newSpawner.ensureRunning(
        signal,
        options.manualRestart ? (options.restartOwner ?? null) : undefined,
        undefined,
        { adoptOnly: options.reconnectPreserved }
      )
      // Reclaim superseded hosts after every adoption or spawn, retaining current and live-pinned versions.
      void pruneOldDaemonHosts(collectPinnedDaemonVersions(runtimeDir), () =>
        recheckPinnedDaemonVersions(runtimeDir)
      )
      handle = newSpawner.getHandle()
      logDaemonMilestone('daemon-current-ready')
      if (isInstallCanceled()) {
        return
      }

      noteDaemonStartStage('connect')
      newAdapter = createCurrentDaemonAdapter(newSpawner, endpoint, runtimeDir, historyDir)
      noteDaemonIncarnationLeasedAtInit(newSpawner, handle?.observedIdentity)
      // Overlap temporary and permanent leases so adoption never leaves a gap.
      await newAdapter.establishLifecycleLease()
      // It answered after all, for example on the last probe before the start gave up.
      clearSilentDaemon()
    } catch (error) {
      endpoint = newSpawner.endpoint
      if (
        !options.onOnlyOlderDaemonsAdopted ||
        isInstallCanceled() ||
        !mayAdoptOlderDaemonsAfter(error, launchSignal)
      ) {
        throw error
      }
      startFailure = { error }
      handle = null
    }
    newAdapter ??= createCurrentDaemonAdapter(newSpawner, endpoint, runtimeDir, historyDir)
    releaseDaemonAdoptionLease(newSpawner.getHandle())
    if (isInstallCanceled()) {
      return
    }
    if (!startFailure) {
      // A daemon kept at launch (busy, or not handed over) is replaced once it drains.
      newAdapter.watchStaleBundleDaemon()
      noteDaemonStartStage('older_daemons')
    }

    // Adopt older daemons (handing over v69+ Rust-backed sessions into current); newer protocols only hold their tabs.
    const current = startFailure
      ? undefined
      : {
          ...endpoint,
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
    if (startFailure && legacyAdapters.length === 0) {
      throw startFailure.error
    }
    const onLegacyRetainedForChats = (adapter: DaemonPtyAdapter) =>
      adoptRetainedRelay(runtimeDir, retained, adapter)
    // An elevated or confirmed restart must adopt the incumbent for teardown without routing new shells to it.
    const replacingIncumbent =
      options.manualRestart &&
      handle?.adopted &&
      (options.restartOwner !== undefined || isElevatedDaemonRestartInFlight())
    // A severed daemon can pass health checks; require a new incarnation before routing fresh terminals.
    const requiresNewIncarnation =
      startFailure !== null || handle?.quarantine === 'host-image-severed'
    routedAdapter =
      options.reconnectPreserved ||
      startFailure ||
      handle?.mode === 'degraded-new-pty-fallback' ||
      replacingIncumbent
        ? new DegradedDaemonPtyProvider({
            current: newAdapter,
            legacy: legacyAdapters,
            onLegacyRetainedForChats,
            fallback: getLocalPtyProvider(),
            initiallyDaemonBacked: options.reconnectPreserved && !handle?.mode,
            mayUnavailableCurrentRun: startFailure
              ? () => legacyDaemonMayStillRun(runtimeDir, PROTOCOL_VERSION)
              : undefined,
            probeCurrentDaemonSpawn: async () => {
              const { socketPath, tokenPath } = newSpawner.endpoint
              const health = await checkDaemonHealth(socketPath, tokenPath)
              if (health === 'unreachable') {
                return health
              }
              return health === 'healthy' &&
                (!requiresNewIncarnation ||
                  hasSeveredDaemonBeenReplaced(getDaemonPidPath(runtimeDir)))
                ? 'healthy'
                : 'cannot-spawn'
            }
          })
        : legacyAdapters.length > 0 || isHoldingForNewerProtocolDaemon()
          ? new DaemonPtyRouter({
              current: newAdapter,
              legacy: legacyAdapters,
              onLegacyRetainedForChats
            })
          : newAdapter
    await discoverRoutedSessions(routedAdapter)
    await connectRetainedRelays(runtimeDir, retained)
    if (isInstallCanceled()) {
      return
    }
    if (options.manualRestart && !(routedAdapter instanceof DegradedDaemonPtyProvider)) {
      await newAdapter.assertRestartHealth(requireDaemonLaunchNonce(handle, newAdapter))
      if (isInstallCanceled()) {
        return
      }
      const local = getLocalPtyProvider()
      if (local instanceof LocalPtyProvider) {
        await shutdownDegradedFallbackSessions(new Map(), local, isInstallCanceled)
      }
      if (isInstallCanceled()) {
        return
      }
    }
    if (options.reconnectPreserved) {
      followRestoredLocalSessions(routedAdapter)
    }
    installDaemonProvider(newSpawner, routedAdapter, retained)
    committed = true
    options.onCommitted?.()
    installSeveredDaemonController(createSeveredDaemonController())
    if (!requiresNewIncarnation) {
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
    if (startFailure) {
      options.onOnlyOlderDaemonsAdopted?.(startFailure.error)
    } else if (process.platform === 'darwin' && newSpawner.getHandle()?.adopted) {
      void reportDaemonAdoption(runtimeDir, endpoint.socketPath, endpoint.tokenPath, newAdapter)
    }
  } catch (error) {
    throw startFailure ? startErrorBehind(error, startFailure.error) : error
  } finally {
    unregisterActiveSpawner()
    if (!committed) {
      await releaseUninstalledDaemons(
        {
          spawner: newSpawner,
          current: newAdapter,
          legacy: legacyAdapters,
          routed: routedAdapter,
          retained
        },
        shouldKillOnCancel
      )
    }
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
