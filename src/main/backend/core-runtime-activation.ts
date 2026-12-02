import type { BackendCoreHost } from './core-runtime'
import { dropUnhostedClientBrowserTabs } from '../runtime/browser/client-pages/client-hosted-browser-tab-records'
import type { OrcadHandle } from '../orcad/serve-startup/orcad-start-contract'
import type { BackendCoreProfileShutdown } from './core-profile-shutdown'
import { prepareBackendDaemon } from './core-daemon-startup'
import { prepareWorktreeRemovalsForStore } from '../workspaces/removal/worktree-removal-records-load'
import { worktreeRemovalLifetime } from '../workspaces/removal/worktree-removal-lifetime'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  describeOrcadBindExposure,
  resolveOrcadBindHost
} from '../../shared/remote-runtime/orcad-lifecycle/orcad-bind-address'
import {
  startOrcadAgentSessionRecordStoreOpen,
  stopOrcadStructuredAgentSessions
} from '../orcad/host-lifecycle/orcad-lifecycle'
import type { BackendServiceCleanup } from './service-composition'
import { bindOrcadStopTerminalAdmission } from '../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { beginOrcadIdleExit } from '../orcad/host-lifecycle/idle-exit/orcad-managed-idle-exit-host'
import {
  orcadSchedulersKeepHostBusy,
  startOrcadSchedulers
} from '../orcad/host-runtime/orcad-schedulers'
import {
  changedAiVaultSearchSettings,
  type AiVaultSearchSettings
} from '../../shared/ai-vault/search/ai-vault-search-settings'
import { adoptWslHostLoginEnvironmentLogged } from '../orcad/host-runtime/orcad-wsl-host-login-environment'
import { createOrcadStartupTiming } from '../orcad/diagnostics/orcad-startup-timing'
import { restoreOrcadTerminalAuthority } from '../orcad/host-runtime/orcad-restored-terminal-authority'
import { installOrcadFeatureReadiness } from '../runtime/rpc/startup/orcad-readiness'
import { isAgentStatusHooksEnabled } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  commitOrcadCandidateWithHealth,
  orcadCandidateUncommitted
} from '../orcad/host-lifecycle/orcad-supervisor-channel'
import { installOrcadConnectorHost } from '../orcad/orcad-orca-account'
import {
  attachOrcadRuntimeServices,
  installOrcadDaemonProviderRelayRoute,
  publishOrcadRuntimeGraph,
  registerOrcadRuntimeShutdownSteps,
  repairOrcadDuplicatePtyPanes,
  startOrcadHostSearchAndModels,
  startOrcadManagedRuntimeReleases
} from '../orcad/host-runtime/orcad-runtime-attachments'

export async function activateBackendRuntime(
  host: BackendCoreHost,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  profileShutdown: BackendCoreProfileShutdown,
  setObservabilityCleanup: (close: () => Promise<void>) => void
): Promise<Pick<OrcadHandle, 'readiness'>> {
  const { options } = host
  const { time: timed, report: reportStartupTiming } = createOrcadStartupTiming()
  // Overlap login-shell probing with imports and store startup.
  const loginEnvironment = adoptWslHostLoginEnvironmentLogged()
  const { ready: daemonStartup } = await prepareBackendDaemon(
    loginEnvironment,
    timed,
    registerCleanup
  )
  const { OrcaRuntimeService } = await import('../runtime/orca-runtime')
  const { createOrcadRuntimeRpcServer } = await import('../orcad/host-runtime/orcad-runtime-rpc')
  const { registerHeadlessPtyRuntime } = await import('../ipc/pty/register-headless-runtime')
  const { getLocalPtyProvider } = await import('../ipc/pty/provider/registry')
  const { installOrcadObservability } = await import('../orcad/diagnostics/orcad-observability')
  setObservabilityCleanup(installOrcadObservability())
  const { ServeReadinessPublisher } = await import('../server/serve-readiness')
  const { servePublishMode } = await import('../server/serve-pairing-readiness')
  const { buildOrcadServeReadiness } = await import('../orcad/serve-startup/orcad-serve-readiness')
  const { createOrcadProfileStateStartup } =
    await import('../orcad/profile-state/orcad-profile-state-startup')
  const { daemonOwnsFreshPersistentPtys } =
    await import('../daemon/providers/lifecycle/daemon-provider-state')
  const { resolveDaemonSessionScrollbackRows } =
    await import('../daemon/sessions/daemon-session-scrollback-window')
  const { collectOrcadHealth } = await import('../orcad/diagnostics/orcad-health')
  const { agentHookServer } = await import('../agent-hooks/server/agent-hook-server')
  await import('../agent-hooks/installation/managed-agent-hook-controls')
  const { agentHookRuntimeDeps } = await import('../agent-hooks/runtime/agent-hook-runtime-deps')
  const { installHookStatusSessionTabsRepublish } =
    await import('../agent-hooks/runtime/hook-status-session-tabs-republish')
  const { startOrcadAgentHookServer, startOrcadManagedAgentHooks, stopOrcadAgentListeners } =
    await import('../orcad/host-runtime/orcad-managed-agent-hooks')
  const { AgentStatusObservedPaneIdentities, AgentStatusObservedPaneIdentityCapture } =
    await import('../runtime/terminal/identity/agent-status-observed-pane-identity')

  const { disposeWatcherProcessAndWait } =
    await import('../ipc/filesystem/watcher-process/parcel-watcher-process')

  let uninstallHookStatusRepublish = (): void => {}
  let uninstallObservedStatusIdentity = (): void => {}
  // Cleanups run in reverse: RPC, then recovery and watchers, then the final flush; the daemon
  // disconnect, registered above, runs last.
  // Registered first so it runs after every consumer of the orchestration database has stopped: a reclaim
  // commit while one still reads would rebuild its history caches on this thread.
  let returnFreePagesAtStop: (() => Promise<void>) | undefined
  registerCleanup(({ failed }) => (failed ? undefined : returnFreePagesAtStop?.()))
  registerCleanup(() => stopOrcadAgentListeners(agentHookServer))
  registerCleanup(() => uninstallHookStatusRepublish())
  registerCleanup(() => uninstallObservedStatusIdentity())
  registerCleanup(profileShutdown.finalize)
  registerCleanup(stopOrcadStructuredAgentSessions)
  registerCleanup(() => disposeWatcherProcessAndWait())
  const { startOrcadDesktopPushService } = await import('../orcad/host-runtime/orcad-desktop-push')

  const runtimeUserDataPath = getAppEnvironment().getPath('userData')
  const { startEventLoopDelayProbe } = await import('../diagnostics/event-loop-delay-probe')
  startEventLoopDelayProbe('orcad', runtimeUserDataPath)
  await timed('cli-launcher', () => host.prepareCliLauncher()).catch((error: unknown) => {
    console.warn('[orcad] Could not prepare the profile CLI launcher', error)
  })
  const idleExitStartup = beginOrcadIdleExit(runtimeUserDataPath)
  const { applyOrcadSessionScannerIdleTimeout } =
    await import('../orcad/host-runtime/orcad-session-scanner-idle')
  await applyOrcadSessionScannerIdleTimeout()
  // Initialize sealing before Store load unseals protected settings.
  await timed('secret-store', () => host.prepareSecrets(runtimeUserDataPath))
  const { store: profileStore, authority: profileStateAuthority } = await timed('profile', () =>
    createOrcadProfileStateStartup(runtimeUserDataPath)
  )
  profileShutdown.store = profileStore
  installOrcadDaemonProviderRelayRoute(daemonStartup, profileStore)
  const { installOrcadUsageService } = await import('../orcad/host-runtime/orcad-usage-service')
  const usageClients = installOrcadUsageService(profileStore, runtimeUserDataPath, registerCleanup)
  registerCleanup(() => worktreeRemovalLifetime.close())
  await timed('worktree-removals', () => prepareWorktreeRemovalsForStore(profileStore))
  const observedPaneIdentities = new AgentStatusObservedPaneIdentities()
  const observedStatusCapture = new AgentStatusObservedPaneIdentityCapture(observedPaneIdentities)
  uninstallObservedStatusIdentity = agentHookServer.subscribeEnrichedStatus((enriched) =>
    observedStatusCapture.observe(enriched)
  )
  // Subscribe before hooks start so early turns are counted.
  const { startOrcadStats } = await import('../orcad/host-runtime/orcad-stats')
  const stats = startOrcadStats(runtimeUserDataPath, agentHookServer, registerCleanup)
  await startOrcadAgentHookServer(agentHookServer, {
    env: 'production',
    userDataPath: runtimeUserDataPath,
    statusHooksEnabled: isAgentStatusHooksEnabled(profileStore.getSettings()),
    // A candidate that is rejected is restored from a snapshot, so it must accept no agent's work until it commits.
    holdIngress: orcadCandidateUncommitted()
  })

  // Reconcile, daemon and runtime all consume this environment.
  await timed('login-env-wait', () => loginEnvironment)
  const managedAgentHooks = startOrcadManagedAgentHooks(
    profileStore,
    (enabled) => agentHookServer.setStatusHooksEnabled(enabled),
    registerCleanup
  )

  // Boots the chat writer during the daemon wait, after login env; restoration consumes this attempt.
  const { installLegacyJournalRetirementRelay } =
    await import('../native-chat/agent-session-journal/journal-legacy-retirement-relay')
  registerCleanup(installLegacyJournalRetirementRelay())
  const chatJournal = await startOrcadAgentSessionRecordStoreOpen(profileStore)

  // Install the daemon provider before PTY handlers can route their first call.
  await daemonStartup

  // Runtime constructor callbacks use this index only after it is installed.
  let sessionSearch: { apply(settings: AiVaultSearchSettings): void; dispose(): void } | null = null
  const { orcadCodexAccountHomes } =
    await import('../orcad/account-launch/orcad-codex-account-homes')
  const codexAccountHomes = orcadCodexAccountHomes(
    () => profileStore.getSettings(),
    registerCleanup
  )

  // Gates open where each phase finishes today; RPC starts after all of them.
  const featureReadiness = installOrcadFeatureReadiness()
  const { createOrcadAccountServices } =
    await import('../orcad/account-launch/orcad-account-services')
  const accountLaunch = createOrcadAccountServices({
    store: profileStore,
    setClaudeStatusLineListener: (listener) =>
      agentHookServer.setClaudeStatusLineListener(listener),
    registerCleanup,
    clientCodexHomes: codexAccountHomes
  })
  const { loadAgentSessionClaimSigner } =
    await import('../runtime/agent-session/ownership/agent-session-claim-identity')
  const { createOrcadPairedEnvironmentOptions } =
    await import('../orcad/host-runtime/orcad-paired-environment-options')
  const pairedEnvironments = createOrcadPairedEnvironmentOptions()
  const runtime = new OrcaRuntimeService(profileStore, stats, {
    legacyStructuredSessionTabIds: chatJournal.open.legacySessionTabIds,
    // Persistent signatures let restarted runtimes adopt PTYs owned before restart.
    agentSessionClaimSigner: loadAgentSessionClaimSigner(runtimeUserDataPath, runtimeUserDataPath),
    getAdditionalAiVaultCodexHomePaths: () => [
      ...codexAccountHomes.listSessionHomes(),
      ...(accountLaunch?.listCodexSessionHomes() ?? [])
    ],
    // WSL must retain desktop-pushed CODEX_HOME instead of host-selected resolvers.
    ...accountLaunch?.runtimeDeps,
    ...agentHookRuntimeDeps(agentHookServer, observedPaneIdentities, () =>
      profileStore.getSettings()
    ),
    // Resolve lazily because daemon swaps replace the provider after construction.
    getLocalProvider: () => getLocalPtyProvider(),
    ...pairedEnvironments.runtimeOptions,
    // Read current daemon ownership; failed/degraded launch cannot claim fresh PTY persistence.
    canRecoverPersistentLocalPtys: () => daemonOwnsFreshPersistentPtys(),
    // Node hosts cannot promote into desktop windows; override the constructor’s openable default.
    getDesktopWindowStatus: () => 'blocked',
    // No renderer reveals from this model; it keeps the daemon's live window, which deeper snapshot reads ask first.
    headlessTerminalScrollbackRows: resolveDaemonSessionScrollbackRows(),
    // Unchanged settings would reconstruct a healthy search index; deduplicate before apply.
    applySessionSearchSettings: (before, after) => {
      const next = changedAiVaultSearchSettings(before, after)
      if (next) {
        sessionSearch?.apply(next)
      }
    }
  })
  bindOrcadStopTerminalAdmission(runtime.terminalUpdateAdmission)
  profileShutdown.paneGrids = runtime
  profileShutdown.paintLedger = runtime
  runtime.beginStructuredAgentSessionStartupOpen(chatJournal.maintenanceAfter, chatJournal.open)
  const relay = await attachOrcadRuntimeServices({
    runtime,
    store: profileStore,
    registerCleanup,
    attachAccounts: () => accountLaunch?.attachToRuntime(runtime)
  })
  // A headless host dials its own paired servers; one removed by `orca environment rm` must stop.
  const { watchRemovedRuntimeEnvironmentTransports } =
    await import('../ipc/runtime-environments/catalog/runtime-environment-removed-transports')
  registerCleanup(watchRemovedRuntimeEnvironmentTransports(runtimeUserDataPath))
  // Restore prior desktop-pushed account selection before automations or CLI launches.
  const { restoreOrcadHostAccountLaunchEnv } =
    await import('../orcad/account-launch/orcad-host-account-launch-env-store')
  restoreOrcadHostAccountLaunchEnv(runtime, runtimeUserDataPath)
  featureReadiness.open('accounts')
  sessionSearch = await startOrcadHostSearchAndModels(profileStore, runtimeUserDataPath)
  featureReadiness.open('sessionSearch')
  await repairOrcadDuplicatePtyPanes(profileStore, runtime)

  // Status changes must republish session.tabs to paired clients.
  uninstallHookStatusRepublish = installHookStatusSessionTabsRepublish(
    agentHookServer,
    () => runtime
  )
  registerCleanup(runtime.attachAgentStatusStore(agentHookServer))

  // Discovered before PTY registration and restores: hook dispatch does not wait for discovery.
  const { startOrcadPluginHost } = await import('../orcad/host-runtime/orcad-plugin-host')
  const { discovered } = startOrcadPluginHost({
    runtime,
    store: profileStore,
    agentHookServer,
    userDataPath: runtimeUserDataPath,
    registerCleanup
  })
  await waitForPluginDiscovery(discovered)

  // Headless registration threads Store into persistence; account homes prefer client then host selection.
  // WSL has no host selection and keeps the desktop-prepared environment.
  await registerHeadlessPtyRuntime(
    runtime,
    async (target, launchEnv, context) =>
      (await codexAccountHomes.selectLaunchHome(target, launchEnv, context)) ??
      (accountLaunch ? accountLaunch.prepareCodexHome(target, launchEnv, context) : null),
    () => profileStore.getSettings(),
    accountLaunch?.prepareClaudeAuth,
    profileStore,
    accountLaunch?.prepareCodexSessionResume
  )

  // Recover browser/orchestration authority before clients attach to the runtime graph.
  runtime.rehydrateClientHostedBrowserPages()
  dropUnhostedClientBrowserTabs(runtime)

  await restoreOrcadTerminalAuthority(runtime, timed, featureReadiness)
  runtime.agentTransitions.seedRestoredRows()
  void runtime.sidebarFacts?.reconcileSortStampTiers(getLocalPtyProvider())

  registerOrcadRuntimeShutdownSteps(runtime, registerCleanup)
  returnFreePagesAtStop = async () => {
    const { maintainOrchestrationDbAtQuit } =
      await import('../runtime/orchestration/db/maintenance/orchestration-db-incremental-conversion')
    await maintainOrchestrationDbAtQuit(runtime, { convert: false })
  }

  // Recovery establishes terminal/dispatch identities before fencing observations.
  observedStatusCapture.attach(runtime)
  agentHookServer.setCliWriterExecutionMatcher(observedPaneIdentities, runtime)
  agentHookServer.setClaudePermissionHolds(runtime.terminalWorkerApprovals)
  await publishOrcadRuntimeGraph(runtime)

  const connector = await installOrcadConnectorHost(runtime, profileStore, registerCleanup)

  const bindHost = resolveOrcadBindHost(options.bind)
  const rpc = createOrcadRuntimeRpcServer(runtime, runtimeUserDataPath, options, bindHost)
  pairedEnvironments.bindRpc(rpc)
  runtime.setAgentSenderPeerKey(() => rpc.getE2EEPublicKey())
  // Stop RPC before cleanup can tear down writers and runtime state.
  registerCleanup(() => rpc.stop())
  await timed('rpc', () => rpc.start())
  // Nothing below may reach a client until a candidate's supervisor has durably committed it.
  const collectHealth = await commitOrcadCandidateWithHealth(
    () =>
      collectOrcadHealth(
        getAppEnvironment().getVersion(),
        profileStateAuthority,
        idleExitStartup.previousIdleStop
      ),
    () => ({
      pid: process.pid,
      runtimeId: runtime.getRuntimeId(),
      boundEndpoint: rpc.getWebSocketEndpoint()
    })
  )
  rpc.openCommittedAdmission()
  await agentHookServer.openHeldIngress()
  worktreeRemovalLifetime.resume(() => runtime.finishInterruptedWorktreeRemovals())
  void import('../workspaces/removal/worktree-trash')
    .then(async ({ collectWorktreeTrashSweepRoots, sweepStaleWorktreeTrash }) =>
      sweepStaleWorktreeTrash(
        await collectWorktreeTrashSweepRoots(profileStore.getRepos(), profileStore.getSettings(), {
          signal: worktreeRemovalLifetime.signal
        }),
        { signal: worktreeRemovalLifetime.signal }
      )
    )
    .catch((error) => {
      console.warn('[worktrees] Failed to sweep leftover worktree directories:', error)
    })
  startOrcadSchedulers(runtime, profileStore, usageClients, registerCleanup)
  connector.connect()
  relay.start(rpc)
  startOrcadDesktopPushService(runtime, rpc)
  console.error(`[orcad] ${describeOrcadBindExposure(bindHost)}`)

  const readiness = await buildOrcadServeReadiness({
    options,
    runtimeId: runtime.getRuntimeId(),
    rpc,
    collectHealth
  })

  await new ServeReadinessPublisher().publish(readiness, servePublishMode(options))
  // Background chat-journal maintenance, CI-line watches and runtime release reclaim start once this host is serving.
  chatJournal.serving(runtime)
  await startOrcadManagedRuntimeReleases(runtime)
  reportStartupTiming()
  managedAgentHooks.readinessPublished()

  await idleExitStartup.start({
    rpc,
    agentStates: () => agentHookServer.getStatusSnapshot(),
    hasStagedMigration: () => profileStore.hasStagedOrcadMigrationCatalog(),
    automationsBusy: () => orcadSchedulersKeepHostBusy(runtime, profileStore),
    emulatorsBusy: async () =>
      (await runtime.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false,
    registerCleanup
  })
  return { readiness }
}

const PLUGIN_DISCOVERY_STARTUP_WAIT_MS = 10_000

async function waitForPluginDiscovery(discovered: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), PLUGIN_DISCOVERY_STARTUP_WAIT_MS)
  })
  const result = await Promise.race([discovered, timedOut])
  clearTimeout(timer)
  if (result === 'timeout') {
    console.warn(
      '[plugins] plugin discovery is slow; starting terminals before plugin hooks are ready'
    )
  }
}
