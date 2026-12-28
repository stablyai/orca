import { registerAgentCliConsent } from '../runtime/host-runtime-capabilities'
import { agentCliAutoUpdate } from '../runtime/construction/runtime-agent-cli-auto-update'
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getOwnedAgentBrowserSocketDirectory } from '../browser/agent-browser/helper-process/agent-browser-process-environment'
import type { DesktopCore } from './desktop-core'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { BrowserExpectedUrlMismatch } from '../../shared/browser/client-hosting/browser-expected-url'
import { BrowserClientPageCommandError } from '../browser/client-pages/execution/browser-client-page-command-failure'
import { startDesktopAgentHooks } from '../agent-hooks/installation/managed-agent-hook-startup'
import { bindFirstCliLaunch } from '../agent-hooks/installation/first-cli-launch-hook-notice'
import { shouldInstallManagedHooks } from '../startup/configure-process'
import { installFirstWorkRenameHookSubscription } from '../agent-hooks/first-work/first-work-rename-hook-subscription'
import { firstWorkRenameDeps } from '../agent-hooks/first-work/first-work-rename-runtime'
import { initializeMainProcessAccountServices } from '../startup/agent-accounts/main-process-account-services'
import {
  initializeMainProcessRuntime,
  configureRuntimeServices
} from '../startup/runtime-startup/main-process-runtime-service'
import { loadStoredBotGroups } from '../bots/groups/bot-group-runtime-registry'
import { desktopAutomationService, loadBotSubsystemsForProfile } from './bot-subsystems-demand'
import { createRendererShutdownCheckpointService } from './renderer-shutdown-checkpoint-service'
import { startProjectOrderFileSync } from '../project-order-file/project-order-file-sync'
import { setupMainProcessPlugins } from '../startup/plugin-startup/lazy-main-process-plugins'
import { prepareWorktreeRemovalsForStore } from '../workspaces/removal/worktree-removal-records-load'
import {
  registerDeferredDesktopCoreServices,
  scheduleDeferredMaintenance,
  startDeferredProviderSync,
  WORKTREE_TRASH_SWEEP_FALLBACK_MS
} from './desktop-core-deferred-maintenance'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { repairDuplicatePtyPanesOnStart } from '../runtime/terminal/identity/moved-pane-owner-rekey'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { installHookStatusSessionTabsRepublish } from '../agent-hooks/runtime/hook-status-session-tabs-republish'
import { installRepoMaintenanceIdleGate } from '../workspaces/catalog/repo-maintenance-idle-gate'
import { startSkillTransactionRecovery } from '../skills/transaction-state/lazy-skill-transaction-startup-recovery'
import { initCohortClassifier } from '../telemetry/cohort-classifier'
import {
  createAutomationRunsDailyOutcomeReporter,
  createOrchestrationDailyOutcomeReporter
} from '../telemetry/daily-outcome-reporters'
import { setOrchestrationPreRetirementHook } from '../runtime/orchestration/db/maintenance/orchestration-db-maintenance'
import { initOnboardingCohortClassifier } from '../telemetry/onboarding-cohort-classifier'
import { StatsCollector } from '../stats/collector'
import { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import { feedAgentSessionStats } from '../stats/agent-session-stats-feed'
import { feedPRRefreshStats } from '../stats/pr-refresh-stats-feed'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

import type {
  DesktopCoreComposition,
  DesktopCoreNative,
  DesktopCorePaths
} from './desktop-core-composition-types'
import { loadOrchestrationDbClassIfPresent } from '../runtime/orchestration/db/orchestration-db-class'
export type { DesktopCoreComposition, DesktopCoreNative, DesktopCorePaths }

function startCoreObservers(core: DesktopCore, store: Store, deps: DesktopCoreComposition): void {
  const { native, paths } = deps
  core.uninstallRepoMaintenanceIdleGate = installRepoMaintenanceIdleGate({
    isQuitting: native.isQuitting,
    isOnBatteryPower: native.isOnBatteryPower,
    subscribeBattery: native.subscribeBattery,
    getWorkingAgentCount: native.getWorkingAgentCount,
    getActiveAgentWorktreeIds: native.getMaintenanceActiveWorktreeIds,
    getRepoPathById: (repoId) => store.getRepo(repoId)?.path,
    isShallowRepackEnabled: () => store.getSettings().experimentalShallowCloneRepack === true
  })
  core.uninstallHookStatusRepublish = installHookStatusSessionTabsRepublish(
    agentHookServer,
    () => core.runtime?.parts.tabs
  )
  core.skillTransactionRecovery = startSkillTransactionRecovery(paths.userData)
  // Hydrate repo count before IPC/window tracking; cohort classification reads it synchronously.
  initCohortClassifier(store)
  initOnboardingCohortClassifier(store)
  core.stats = new StatsCollector()
  feedAgentSessionStats(core.stats, agentHookServer)
  feedPRRefreshStats(core.stats, () => store.getRepos())
  const usageWorktrees = new UsageWorktreeHistory(
    store,
    join(getCanonicalUserDataPath(), 'orca-usage-worktree-history.json')
  )
  core.usageWorktreeHistory = usageWorktrees
  const usage = native.startUsageBackend(usageWorktrees)
  core.claudeUsage = usage.claudeUsage
  core.codexUsage = usage.codexUsage
}

async function sweepOrphanedAgentBrowserSessionsIfPresent(
  userDataPath: string,
  ensureBridge: () => Promise<AgentBrowserBridge | null>
): Promise<void> {
  if (process.env.ORCA_DISABLE_AGENT_BROWSER_SWEEP === '1') {
    return
  }
  const socketDir = getOwnedAgentBrowserSocketDirectory({
    inheritedEnv: process.env,
    platform: process.platform,
    userDataPath
  })
  if (!socketDir) {
    return
  }
  try {
    if ((await readdir(socketDir)).length === 0) {
      return
    }
    await (await ensureBridge())?.sweepOrphanedSessions()
  } catch {
    // Missing socket directory or transient sweep failure: nothing to reclaim on startup.
  }
}

function startBrowserAutomation(
  core: DesktopCore,
  runtime: OrcaRuntimeService,
  native: DesktopCoreNative,
  userDataPath: string
): void {
  runtime.parts.browser.setAgentBrowserBridgeLoader(() =>
    native.createAgentBrowserBridge((worktreeId) =>
      runtime.parts.tabs.notifyMobileSessionTabsChanged(worktreeId)
    )
  )
  // Reclaim browser daemons orphaned by prior crashes/SIGKILL without loading the bridge when empty.
  void sweepOrphanedAgentBrowserSessionsIfPresent(userDataPath, () =>
    runtime.parts.browser.ensureAgentBrowserBridge()
  )
  let dispatcherPromise: Promise<RpcDispatcher> | null = null
  const getDispatcher = (): Promise<RpcDispatcher> => {
    if (!dispatcherPromise) {
      dispatcherPromise = Promise.all([
        import('../runtime/rpc/dispatcher'),
        import('../runtime/rpc/methods/eager-rpc-method-registry')
      ])
        .then(
          ([{ RpcDispatcher: Ctor }, { DEFAULT_RPC_DISPATCH_CONFIG }]) =>
            new Ctor({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
        )
        .catch((error) => {
          dispatcherPromise = null
          throw error
        })
    }
    return dispatcherPromise
  }
  native.configureBrowserAutomation(async (method, params, agent, signal, beforeInvoke) => {
    let guardError: unknown = null
    const runGuard = (): void => {
      try {
        if (signal.aborted) {
          throw new BrowserClientPageCommandError('browser_client_page_command_aborted')
        }
        beforeInvoke?.()
      } catch (error) {
        guardError = error
        throw error
      }
    }
    runGuard()
    const dispatcher = await getDispatcher()
    runGuard()
    const response = await dispatcher.dispatch(
      { id: randomUUID(), authToken: 'local-browser-client-automation', method, params },
      // Why: the cursor, glow and tab badge key off an agent caller; relayed people are not one.
      { signal, caller: agent ? LOCAL_CLI_RPC_CALLER : DESKTOP_RPC_CALLER, beforeInvoke: runGuard }
    )
    if (guardError !== null) {
      throw guardError
    }
    if (!response.ok) {
      const mismatch = BrowserExpectedUrlMismatch.safeParse(response.error.data)
      throw new BrowserClientPageCommandError(response.error.code, {
        expectedUrlMismatch: mismatch.success ? mismatch.data : undefined,
        detail: response.error.message
      })
    }
    return response.result
  })
  // Only Orca-managed emulator helpers belong to workspaces; external serve-sim stays independent. macOS capability gates live in CLI/runtime.
  runtime.parts.browser.setEmulatorBridgeLoader(async () => {
    const { EmulatorBridge } = await import('../emulator/emulator-bridge')
    const bridge = new EmulatorBridge()
    core.emulatorBridge = bridge
    return bridge
  })
}

/** Composes the desktop application core into `core`, in startup order, over the opened profile Store. */
export async function composeDesktopCore(
  core: DesktopCore,
  deps: DesktopCoreComposition
): Promise<void> {
  const { store, paths, native } = deps
  // Load interrupted deletion records before listings so first paint shows Deleting.
  await prepareWorktreeRemovalsForStore(store)
  native.startObservers()
  startCoreObservers(core, store, deps)
  await initializeMainProcessAccountServices(core, {
    store,
    homePath: paths.home,
    isQuitting: native.isQuitting,
    openExternal: native.openExternal
  })
  // Serve answers phones and paired desktops at once; a desktop profile without them loads them on demand.
  // Restart recovery reads an existing orchestration database synchronously during construction.
  await Promise.all([
    loadBotSubsystemsForProfile(store, native.isServeMode()),
    loadOrchestrationDbClassIfPresent(store)
  ])
  const runtime = initializeMainProcessRuntime(core, {
    store,
    stats: core.stats!,
    userDataPath: paths.userData,
    isPackaged: paths.isPackaged,
    servedOrcaProfileId: native.servedOrcaProfileId(),
    desktopHost: native.desktopHost,
    awaitLocalPtyProviderStartup: deps.awaitLocalPtyProviderStartup,
    registerCleanup: deps.registerCleanup
  })
  await loadStoredBotGroups(runtime)
  if (!native.isServeMode()) {
    // Converted only by the desktop quit.
    runtime.parts.orchestration.allowOrchestrationDbConversion()
    setOrchestrationPreRetirementHook(createOrchestrationDailyOutcomeReporter(store))
  }
  core.projectOrderFileSync = await startProjectOrderFileSync(
    {
      homePath: paths.home,
      onCanonicalOrderChanged: () => runtime.parts.events.notifyReposChangedForRemoteClients()
    },
    deps.registerCleanup
  )
  const { windowOwnership } = runtime.parts.window
  core.rendererCheckpoint = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.parts.resume.quitResumeRecordsFor(session),
    (session, partition) => runtime.parts.resume.shutdownReconnectFactsFor(session, partition),
    {
      ownerOf: (workspace) => windowOwnership.ownerOf(workspace),
      shareOf: (windowKey, workspace) => windowOwnership.shareOf(windowKey, workspace),
      updateWindowView: (key, update) => windowOwnership.updateWindowView(key, update),
      hasSecondaryClaims: () => windowOwnership.hasSecondaryClaims(),
      runtimeRehydration: windowOwnership.runtimeRehydration
    }
  )
  core.automations = desktopAutomationService(runtime, {
    store,
    runtime,
    claudeUsage: core.claudeUsage!,
    codexUsage: core.codexUsage!,
    // Remote clients mirror schedules; only server processes execute remote_host_service ownership.
    allowRemoteHostScheduling: native.isServeMode(),
    // A macOS update closes windows long before will-quit.
    isHostQuitting: () => native.isQuitting() || native.isNativeUpdateInstallUnderWay(),
    onTelemetryTick: native.isServeMode()
      ? undefined
      : createAutomationRunsDailyOutcomeReporter(store)
  })
  configureRuntimeServices(core, runtime, {
    store,
    userDataPath: paths.userData,
    isPackaged: paths.isPackaged
  })
  installFirstWorkRenameHookSubscription(firstWorkRenameDeps(store, runtime))
  await setupMainProcessPlugins(core, store)
  startBrowserAutomation(core, runtime, native, paths.userData)
  const { promise: providerMaintenanceReady, resolve: releaseProviderMaintenance } =
    Promise.withResolvers<void>()
  registerDeferredDesktopCoreServices(
    core,
    runtime,
    store,
    native.isQuitting,
    providerMaintenanceReady
  )
  scheduleDeferredMaintenance(runtime, store, deps, () => releaseProviderMaintenance())
  native.startThemeAndSpeech(WORKTREE_TRASH_SWEEP_FALLBACK_MS)
  startDeferredProviderSync(providerMaintenanceReady, deps)
  // Register launch reconciliation now; defer background probes and scratch cleanup until first paint.
  startDesktopAgentHooks({
    store,
    providerMaintenanceReady,
    isPackaged: paths.isPackaged,
    installManagedHooks: shouldInstallManagedHooks(!paths.isPackaged),
    isQuitting: native.isQuitting,
    resolveCodexAccountHomes: () =>
      core.codexRuntimeHome?.getManagedHostAccountHomesForSessionDiscovery() ?? [],
    resolveCodexLaunchHome: () => {
      if (!core.codexRuntimeHome) {
        throw new Error('Codex runtime home service is not initialized')
      }
      return core.codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnly()
    }
  })
  bindFirstCliLaunch({ store, sendToPty: runtime.parts.window.sendAgentHookNotice })
  native.startCrashObservers()
  // Await duplicate-pane repair behind queued writes; all later phases must read the repaired tree.
  await repairDuplicatePtyPanesOnStart(store.parts.layoutCommands, runtime.parts)
  registerAgentCliConsent(runtime, store)
  agentCliAutoUpdate(runtime).activate()
  logStartupMilestone('services-initialized')
}
