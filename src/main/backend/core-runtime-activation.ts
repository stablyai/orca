import { finishDesktopRuntime } from './desktop-runtime-shutdown'
import { startRestoredStatusSweep } from '../startup/pty-startup/desktop-terminal-restore'
import type { CodexRuntimeHomeService } from '../codex-accounts/runtime-home-service'
import { stopQuitService } from '../startup/quit/quit-service-stop'
import { installWslOrcadAccountShim } from '../startup/wsl-startup/wsl-orcad-account-env-wiring'
import { scheduleRebootRecovery } from '../startup/pty-startup/reboot-recovery'
import type { BackendCoreHost } from './core-runtime'
import type { OrcadHandle } from '../orcad/serve-startup/orcad-start-contract'
import type { BackendCoreProfileShutdown } from './core-profile-shutdown'
import { installBackendProviderRoutes, prepareBackendDaemon } from './core-daemon-startup'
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
import { closeRemoteServerUpdater } from '../runtime/hosts/management/remote-server-updater'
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
import { createOrcadStartupTimingForHost } from '../orcad/diagnostics/orcad-startup-timing'
import { restoreOrcadTerminalAuthority } from '../orcad/host-runtime/orcad-restored-terminal-authority'
import { installOrcadFeatureReadiness } from '../runtime/rpc/startup/orcad-readiness'
import { registerRuntimeMetadataCleanup } from './runtime-metadata-cleanup'
import { setGiteaApiBaseUrlResolver } from '../gitea/auth-config'
import { isAgentStatusHooksEnabled } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  commitOrcadCandidateWithHealth,
  orcadCandidateUncommitted
} from '../orcad/host-lifecycle/orcad-supervisor-channel'
import { installOrcadConnectorHost } from '../orcad/orcad-orca-account'
import {
  attachOrcadRuntimeServices,
  maintainOrcadOrchestrationDbAtQuit,
  publishOrcadRuntimeGraph,
  registerOrcadRuntimeShutdownSteps,
  repairOrcadDuplicatePtyPanes,
  startOrcadHostSearchAndModels,
  startOrcadManagedRuntimeReleases,
  sweepOrcadWorktreeTrash
} from '../orcad/host-runtime/orcad-runtime-attachments'
import { startBackendRuntimeRpc } from './backend-runtime-rpc-startup'

export async function activateBackendRuntime(
  host: BackendCoreHost,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  profileShutdown: BackendCoreProfileShutdown,
  setObservabilityCleanup: (close: () => Promise<void>) => void
): Promise<Pick<OrcadHandle, 'readiness'>> {
  const { time: timed, report } = createOrcadStartupTimingForHost(host.onProgress)
  // Overlap login-shell probing with imports and store startup.
  const loginEnvironment = timed('login-env', adoptWslHostLoginEnvironmentLogged)
  const { ready: daemonStartup } = await prepareBackendDaemon(
    loginEnvironment,
    timed,
    registerCleanup,
    host.helperRuntime,
    host.onProgress
  )
  // A failed profile open must release a pending cold launch before daemon cleanup waits for it.
  if (host.helperRuntime) {
    registerCleanup(host.helperRuntime.cancel)
  }
  const { attachSharedRuntimeHostPorts, bindSharedRuntimeAgentHooks, createSharedOrcaRuntime } =
    await import('./shared-runtime-construction')
  const { createOrcadRuntimeRpcServer } = await import('../orcad/host-runtime/orcad-runtime-rpc')
  const { registerHeadlessPtyRuntime } = await import('../ipc/pty/register-headless-runtime')
  const { getLocalPtyProvider } = await import('../providers/pty/registry')
  const { installOrcadObservability } = await import('../orcad/diagnostics/orcad-observability')
  setObservabilityCleanup(installOrcadObservability(host.desktopProfile))
  const { ServeReadinessPublisher } = await import('../server/serve-readiness')
  const { servePublishMode } = await import('../server/serve-pairing-readiness')
  const { markProfileServedByOrcaServe } =
    await import('../wsl/host-lifecycle/orca-serve-profile-marker')
  const { buildOrcadServeReadiness } = await import('../orcad/serve-startup/orcad-serve-readiness')
  const { createOrcadProfileStateStartup } =
    await import('../orcad/profile-state/orcad-profile-state-startup')
  const { daemonOwnsFreshPersistentPtys, getDaemonProvider } =
    await import('../daemon/providers/lifecycle/daemon-provider-state')
  const { resolveDaemonSessionScrollbackRows } =
    await import('../daemon/sessions/daemon-session-scrollback-window')
  const { collectOrcadHealth } = await import('../orcad/diagnostics/orcad-health')
  const { agentHookServer } = await import('../agent-hooks/server/agent-hook-server')
  await import('../agent-hooks/installation/managed-agent-hook-controls')
  const { ensureAgentHookBirthProof } =
    await import('../agent-hooks/installation/agent-hook-birth-proof')
  const { applyHookSettings, hookServerSettings, syncHookServerSettingsOnChange } =
    await import('../agent-hooks/installation/agent-hook-host-settings')
  const { bindFirstCliLaunch } =
    await import('../agent-hooks/installation/first-cli-launch-hook-notice')
  const { installHookStatusSessionTabsRepublish } =
    await import('../agent-hooks/runtime/hook-status-session-tabs-republish')
  const { startOrcadAgentHookServer, startOrcadManagedAgentHooks, stopOrcadAgentListeners } =
    await import('../orcad/host-runtime/orcad-managed-agent-hooks')
  const { AgentStatusObservedPaneIdentities, AgentStatusObservedPaneIdentityCapture } =
    await import('../runtime/terminal/identity/agent-status-observed-pane-identity')

  const { disposeWatcherProcessAndWait } =
    await import('../filesystem/watcher-process/parcel-watcher-process')

  let uninstallHookStatusRepublish = (): void => {}
  let uninstallObservedStatusIdentity = (): void => {}
  // Cleanups run in reverse: RPC, then recovery and watchers, then the final flush; the daemon
  // disconnect, registered above, runs last.
  const clearRuntimeMetadataAtStop = registerRuntimeMetadataCleanup(registerCleanup)
  // Registered early so it runs after every consumer of the orchestration database has stopped: a reclaim
  // commit while one still reads would rebuild its history caches on this thread.
  let returnFreePagesAtStop: (() => Promise<void>) | undefined
  registerCleanup(({ failed }) => (failed ? undefined : returnFreePagesAtStop?.()))
  registerCleanup(() => stopOrcadAgentListeners(agentHookServer))
  registerCleanup(() => uninstallHookStatusRepublish())
  registerCleanup(() => uninstallObservedStatusIdentity())
  registerCleanup(profileShutdown.finalize)
  registerCleanup(async ({ reason }) => {
    // Disposal fences subscriptions synchronously. Let chats stop while watcher children exit.
    const results = await Promise.allSettled([
      disposeWatcherProcessAndWait(),
      stopOrcadStructuredAgentSessions(reason)
    ])
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : []
    )
    if (failures.length === 1) {
      throw failures[0]
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, 'backend_service_cleanup_failed')
    }
  })
  // An update's download, staging and collection must not outlive the host that started them.
  registerCleanup(closeRemoteServerUpdater)
  const { startOrcadDesktopPushService } = await import('../orcad/host-runtime/orcad-desktop-push')

  const runtimeUserDataPath = getAppEnvironment().getPath('userData')
  const { startEventLoopDelayProbe } = await import('../diagnostics/event-loop-delay-probe')
  startEventLoopDelayProbe('orcad', runtimeUserDataPath)
  await timed('cli-launcher', () => host.prepareCliLauncher()).catch((error: unknown) => {
    console.warn('[orcad] Could not prepare the profile CLI launcher', error)
  })
  const idleExitStartup = beginOrcadIdleExit(runtimeUserDataPath)
  const { configureOrcadSessionScanner } =
    await import('../orcad/host-runtime/orcad-session-scanner-idle')
  await configureOrcadSessionScanner(runtimeUserDataPath)
  // Initialize sealing before Store load unseals protected settings.
  await timed('secret-store', () => host.prepareSecrets(runtimeUserDataPath))
  const { store: profileStore, authority: profileStateAuthority } = await timed('profile', () =>
    createOrcadProfileStateStartup(runtimeUserDataPath, host)
  )
  profileShutdown.store = profileStore
  const updateWslHookSettings =
    host.desktopProfile && process.platform === 'win32'
      ? await (
          await import('./core-desktop-wsl-hook-settings')
        ).prepareDesktopWslHookSettings(profileStore, agentHookServer)
      : undefined
  setGiteaApiBaseUrlResolver(() => profileStore.getSettings().giteaApiBaseUrl)
  await host.prepareFirstRunEducation?.(profileStore, profileStateAuthority)
  await host.helperRuntime?.prepare(profileStore)
  const isDesktop = Boolean(host.desktopProfile)
  await installBackendProviderRoutes(daemonStartup, profileStore, isDesktop)
  const { installOrcadUsageService } = await import('../orcad/host-runtime/orcad-usage-service')
  const usageClients = installOrcadUsageService(
    profileStore,
    runtimeUserDataPath,
    registerCleanup,
    host.getUsageTelemetry?.()
  )
  registerCleanup(() => worktreeRemovalLifetime.close())
  await timed('worktree-removals', () => prepareWorktreeRemovalsForStore(profileStore))
  const observedPaneIdentities = new AgentStatusObservedPaneIdentities()
  const observedStatusCapture = new AgentStatusObservedPaneIdentityCapture(observedPaneIdentities)
  uninstallObservedStatusIdentity = observedStatusCapture.subscribe(agentHookServer)
  const { startOrcadStats } = await import('../orcad/host-runtime/orcad-stats')
  const stats = startOrcadStats(runtimeUserDataPath, agentHookServer, registerCleanup, profileStore)
  let activeRuntime: Parameters<NonNullable<BackendCoreHost['exposeRuntime']>>[0] | null = null
  // Start the new-profile check before hook server or startup installs can read or write hooks.
  const birthProof = isDesktop ? ensureAgentHookBirthProof(profileStore) : null
  if (birthProof) {
    void birthProof.then(() => applyHookSettings(agentHookServer, profileStore.getSettings()))
  }
  const publishStatus = host.installDesktopAgentStatusPublisher?.(agentHookServer, registerCleanup)
  let desktopHome: CodexRuntimeHomeService | null = null
  await startOrcadAgentHookServer(
    agentHookServer,
    {
      ...(isDesktop
        ? hookServerSettings(profileStore.getSettings(), () => activeRuntime)
        : { statusHooksEnabled: isAgentStatusHooksEnabled(profileStore.getSettings()) }),
      env: host.agentHookEnv ?? 'production',
      userDataPath: runtimeUserDataPath,
      endpointNamespace: host.agentHookEndpointNamespace,
      holdIngress: orcadCandidateUncommitted()
    },
    isDesktop
  )

  // Reconcile, daemon and runtime all consume this environment.
  await timed('login-env-wait', () => loginEnvironment)
  const managedAgentHooks = startOrcadManagedAgentHooks(
    profileStore,
    isDesktop
      ? (updateWslHookSettings ??
          ((updates, settings) =>
            syncHookServerSettingsOnChange(agentHookServer, updates, settings)))
      : (updates, settings) => {
          if ('agentStatusHooksEnabled' in updates) {
            agentHookServer.setStatusHooksEnabled(isAgentStatusHooksEnabled(settings))
          }
        },
    registerCleanup,
    isDesktop ? () => desktopHome : undefined
  )

  // Boots the chat writer during the daemon wait, after login env; restoration consumes this attempt.
  const { installLegacyJournalRetirementRelay } =
    await import('../native-chat/agent-session-journal/legacy-retirement/journal-legacy-retirement-relay')
  registerCleanup(installLegacyJournalRetirementRelay())
  const chatJournal = await startOrcadAgentSessionRecordStoreOpen(profileStore)

  // Install the daemon provider before PTY handlers can route their first call.
  await (host.helperRuntime?.macosLoginSessionWatch
    ? timed('daemon-wait', () => daemonStartup)
    : daemonStartup)
  if (host.elevatedTerminalRestart && getDaemonProvider()) {
    const { signal, confirm } = host.elevatedTerminalRestart
    await timed('administrator-terminals', async () => {
      const { restartLocalTerminalsAfterElevation } =
        await import('../windows/restart-local-terminals-after-elevation')
      await restartLocalTerminalsAfterElevation(signal, confirm, () =>
        host.onProgress?.('administrator-daemon-start')
      )
    }).catch((error) => console.warn('[daemon] Elevated terminal restart failed:', error))
  }

  // Runtime constructor callbacks use this index only after it is installed.
  let sessionSearch: { apply(settings: AiVaultSearchSettings): void; dispose(): void } | null = null
  const { orcadCodexAccountHomes } =
    await import('../orcad/account-launch/orcad-codex-account-homes')
  const getSettings = () => profileStore.getSettings()
  const codexAccountHomes = orcadCodexAccountHomes(getSettings, registerCleanup)

  // Gates open where each phase finishes today; RPC starts after all of them.
  const featureReadiness = installOrcadFeatureReadiness()
  const { createOrcadAccountServices } =
    await import('../orcad/account-launch/orcad-account-services')
  const desktopAccounts = host.desktopProfile
    ? (await import('./desktop-account-startup')).createDesktopAccountStartup(
        profileStore,
        registerCleanup
      )
    : undefined
  const accountLaunch = createOrcadAccountServices({
    desktopOptions: desktopAccounts?.options,
    store: profileStore,
    setClaudeStatusLineListener: (listener) =>
      agentHookServer.setClaudeStatusLineListener(listener),
    registerCleanup,
    clientCodexHomes: codexAccountHomes,
    statusBarVisibility: host.statusBarVisibility
  })
  if (desktopAccounts && accountLaunch) {
    installWslOrcadAccountShim(profileStore, accountLaunch)
    await desktopAccounts.start(accountLaunch.codexRuntimeHome)
    desktopHome = accountLaunch.codexRuntimeHome
  }
  const { loadAgentSessionClaimSigner } =
    await import('../runtime/agent-session/ownership/agent-session-claim-identity')
  const { createOrcadPairedEnvironmentOptions } =
    await import('../orcad/host-runtime/orcad-paired-environment-options')
  const pairedEnvironments = createOrcadPairedEnvironmentOptions(
    isDesktop,
    host.desktopPairing?.onEnvironmentVerified
  )
  // A headless host runs its connectors and automations from startup.
  await (await import('../runtime/construction/bot-subsystems-slot')).loadBotSubsystems()
  const getAdditionalCodexHomePaths = (): readonly string[] =>
    codexAccountHomes.listSessionHomes().concat(accountLaunch?.listCodexSessionHomes() ?? [])
  const workspaceServices = isDesktop
    ? await import('../runtime/construction/desktop-workspace-services')
    : undefined
  const userDataPath = () => runtimeUserDataPath
  const { runtime } = createSharedOrcaRuntime({
    workspaceSleepPlatform: workspaceServices?.desktopWorkspaceSleepPlatform(
      profileStore,
      userDataPath
    ),
    store: profileStore,
    stats,
    agentSessionClaimSigner: loadAgentSessionClaimSigner(runtimeUserDataPath, runtimeUserDataPath),
    agentHookServer,
    observedPaneIdentities,
    legacyStructuredSessionTabIds: chatJournal.open.legacySessionTabIds,
    accounts: {
      getAdditionalAiVaultCodexHomePaths: getAdditionalCodexHomePaths,
      ...accountLaunch?.runtimeDeps
    },
    pairedEnvironments: pairedEnvironments.runtimeOptions,
    desktopHost: host.desktopTerminal,
    skillTransactionRecovery: host.startSkillTransactionRecovery?.(),
    ptyHost: {
      canRecoverPersistentLocalPtys: () => getDaemonProvider() !== null,
      areFreshLocalPtysPersistent: () => daemonOwnsFreshPersistentPtys(),
      headlessTerminalScrollbackRows: resolveDaemonSessionScrollbackRows()
    },
    applySessionSearchSettings: (before, after) => {
      const next = changedAiVaultSearchSettings(before, after)
      if (next) {
        sessionSearch?.apply(next)
      }
    }
  })
  activeRuntime = runtime
  if (workspaceServices) {
    profileShutdown.finishDesktopRuntime = () => finishDesktopRuntime(runtime)
    // Install sleep holds before terminal restore or SSH startup can dial a sleeping VM.
    workspaceServices.installDesktopWorkspaceVmWaker(runtime, userDataPath)
    const { wireRecipeWorkspaceRemoval } =
      await import('../ephemeral-vm/recipe-workspace-removal-wiring')
    wireRecipeWorkspaceRemoval(runtime, profileStore, userDataPath)
    bindFirstCliLaunch({ store: profileStore, sendToPty: runtime.parts.window.sendAgentHookNotice })
  }
  bindOrcadStopTerminalAdmission(runtime.parts.ptyHost.terminalUpdateAdmission)
  profileShutdown.paneGrids = runtime.parts.views
  profileShutdown.browserMetadata = runtime.parts.browser
  profileShutdown.paintLedger = runtime.parts.output
  runtime.parts.chats.beginStructuredAgentSessionStartupOpen(
    chatJournal.maintenanceAfter,
    chatJournal.open
  )
  const { relay, orcaAccount } = await attachOrcadRuntimeServices({
    browsers: host.browsers,
    runtime,
    store: profileStore,
    userDataPath: runtimeUserDataPath,
    registerCleanup,
    attachAccounts: () => accountLaunch?.attachToRuntime(runtime)
  })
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
    () => runtime.parts.tabs
  )
  registerCleanup(runtime.attachAgentStatusStore(agentHookServer))
  publishStatus?.(runtime)

  // Headless registration threads Store into persistence; account homes prefer client then host selection.
  // WSL has no host selection and keeps the desktop-prepared environment.
  await registerHeadlessPtyRuntime(
    runtime,
    async (target, launchEnv, context) =>
      (await codexAccountHomes.selectLaunchHome(target, launchEnv, context)) ??
      (accountLaunch ? accountLaunch.prepareCodexHome(target, launchEnv, context) : null),
    getSettings,
    accountLaunch?.prepareClaudeAuth,
    profileStore,
    accountLaunch?.prepareCodexSessionResume,
    desktopAccounts && accountLaunch
      ? { ...host.desktopTerminal, ...desktopAccounts.pty }
      : host.desktopTerminal,
    isDesktop
  )

  // Recover browser/orchestration authority before clients attach to the runtime graph.
  attachSharedRuntimeHostPorts(runtime, { desktopHost: host.desktopTerminal })

  await restoreOrcadTerminalAuthority(
    runtime,
    timed,
    featureReadiness,
    getLocalPtyProvider,
    host.windowRestoresTerminals,
    isDesktop ? () => startRestoredStatusSweep(runtime, profileStore) : undefined
  )

  registerOrcadRuntimeShutdownSteps(runtime, profileStore, registerCleanup)
  returnFreePagesAtStop = () => maintainOrcadOrchestrationDbAtQuit(runtime)
  // Replay startup statuses even when the window will restore terminal identities later.
  const hooks = bindSharedRuntimeAgentHooks(
    runtime,
    agentHookServer,
    observedPaneIdentities,
    observedStatusCapture
  )
  registerCleanup(hooks)
  await publishOrcadRuntimeGraph(runtime, {
    permanentHeadless: !host.desktopTerminal,
    windowRestoresTerminals: host.windowRestoresTerminals
  })

  const connector = await installOrcadConnectorHost(
    runtime,
    profileStore,
    registerCleanup,
    host.desktopProfile ? 'desktop' : 'serve'
  )

  const bindHost = host.desktopProfile ? null : resolveOrcadBindHost(host.options.bind)
  const rpc = createOrcadRuntimeRpcServer(runtime, runtimeUserDataPath, host.options, bindHost)
  host.installMobileListeners?.(rpc)
  pairedEnvironments.bindRpc(rpc)
  host.desktopPairing?.bindDesktopPairing(runtime, profileStore, rpc)
  runtime.parts.tabs.setAgentSenderPeerKey(() => rpc.getE2EEPublicKey())
  const callPluginDesktop = host.callPluginDesktop
  const plugins = callPluginDesktop
    ? await import('./backend-plugins-ipc-registration')
        .then(({ startBackendPlugins }) =>
          startBackendPlugins(
            runtime,
            profileStore,
            registerCleanup,
            callPluginDesktop,
            host.pluginShortcuts
          )
        )
        .catch((error: unknown) => {
          console.warn('[plugins] failed to start plugins:', error)
          void callPluginDesktop({
            kind: 'snapshot',
            snapshot: { approved: [], blocked: [], commands: [], runnable: [], languages: [] }
          }).catch(() => {})
          return undefined
        })
    : undefined
  // Stop RPC before cleanup can tear down writers and runtime state.
  registerCleanup(() => rpc.stop())
  clearRuntimeMetadataAtStop(runtimeUserDataPath, runtime.getRuntimeId())
  if (host.startDesktopConnections) {
    await host.startDesktopConnections(runtime, profileStore, connector.lifetime)
  }
  await timed('rpc', () => startBackendRuntimeRpc(rpc, host.onRuntimeRpcStartFailure))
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
  if (!isDesktop) {
    void scheduleRebootRecovery(runtime, profileStore, agentHookServer, getDaemonProvider())
  }
  worktreeRemovalLifetime.resume(() => runtime.parts.workspaces.finishInterruptedWorktreeRemovals())
  sweepOrcadWorktreeTrash(profileStore, worktreeRemovalLifetime.signal)
  const { automations } = startOrcadSchedulers(
    runtime,
    profileStore,
    usageClients,
    registerCleanup,
    !isDesktop,
    host.getAutomationTelemetryTick?.(),
    isDesktop ? (host.windowRestoresTerminals ? 'initial' : 'replacement') : undefined
  )
  connector.connect()
  relay.start(rpc, host.publishRelayStatus, host.relayNetwork?.())
  startOrcadDesktopPushService(runtime, rpc, host.desktopPairing?.executionHostPushCoverage)
  if (bindHost !== null) {
    console.error(`[orcad] ${describeOrcadBindExposure(bindHost)}`)
  }

  const readiness = await buildOrcadServeReadiness({
    options: host.options,
    runtime,
    rpc,
    collectHealth
  })

  await new ServeReadinessPublisher().publish(readiness, servePublishMode(host.options))
  if (host.startedByOrcaServe) {
    await markProfileServedByOrcaServe(runtimeUserDataPath)
  }
  // Background chat-journal maintenance, CI-line watches and runtime release reclaim start once this host is serving.
  chatJournal.serving(runtime)
  await startOrcadManagedRuntimeReleases(runtime)
  report()
  managedAgentHooks.readinessPublished()

  await idleExitStartup.start({
    rpc,
    agentStates: () => agentHookServer.getStatusSnapshot(),
    hasStagedMigration: () =>
      profileStore.parts.orcadCatalogImports.hasStagedOrcadMigrationCatalog(),
    automationsBusy: () => orcadSchedulersKeepHostBusy(runtime, profileStore),
    emulatorsBusy: async () =>
      (await runtime.parts.browser.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false,
    registerCleanup
  })
  const codexRuntimeHome = accountLaunch?.codexRuntimeHome ?? null
  const fenceCloudForRelaunch = (): void => {
    stopQuitService('connector', connector.fence)
    stopQuitService('phone relay', relay.stop)
  }
  const extra = {
    orcaAccount,
    stats,
    automations,
    getAdditionalCodexHomePaths,
    fenceCloudForRelaunch
  }
  host.exposeRuntime?.(runtime, profileStore, {
    ...extra,
    plugins,
    codexRuntimeHome,
    rpc,
    accountServices: accountLaunch?.services ?? null
  })
  return { readiness }
}
