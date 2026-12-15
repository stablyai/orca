import { join } from 'node:path'
import type { DesktopCore } from './desktop-core'
import type { Store } from '../persistence/loading-store/store'
<<<<<<< HEAD
import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { RuntimeDesktopHostPorts } from '../backend/runtime-desktop-host-ports'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import type { BrowserClientPageAutomationRpc } from '../browser/client-pages/execution/browser-client-page-automation-runtime'
import { startBrowserAutomation } from './desktop-core-browser-automation-startup'
=======
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { BrowserExpectedUrlMismatch } from '../../shared/browser/client-hosting/browser-expected-url'
import { BrowserClientPageCommandError } from '../browser/client-pages/execution/browser-client-page-command-failure'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
import { startCodexHooks } from '../codex/hooks/reconciliation/codex-hook-reconcile'
import { hydrateAgentCliShellPath } from '../agent-hooks/installation/local-agent-cli-presence'
import { isAgentStatusHooksEnabledForAgent } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { reconcileStartupManagedAgentHooks } from '../agent-hooks/installation/managed-agent-hook-startup'
import { shouldInstallManagedHooks } from '../startup/configure-process'
import { installFirstWorkRenameHookSubscription } from '../agent-hooks/first-work/first-work-rename-hook-subscription'
import { installAgentTurnWorktreeActivity } from '../agent-hooks/runtime/agent-turn-worktree-activity'
import { installExternalWorktreeLineageAdoption } from '../workspaces/lineage/external-worktree-lineage-adoption-hook'
import { firstWorkRenameDeps } from '../agent-hooks/first-work/first-work-rename-runtime'
import { initializeMainProcessAccountServices } from '../startup/agent-accounts/main-process-account-services'
import {
  initializeMainProcessRuntime,
  configureRuntimeServices
} from '../startup/runtime-startup/main-process-runtime-service'
import { createRuntimeAutomationService } from '../automations/runtime-automation-service'
import { createRendererShutdownCheckpointService } from './renderer-shutdown-checkpoint-service'
import { initializeMainProcessPlugins } from '../startup/plugin-startup/main-process-plugins'
import { prepareWorktreeRemovalsForStore } from '../workspaces/removal/worktree-removal-records-load'
import {
  registerDeferredDesktopCoreServices,
  scheduleDeferredMaintenance,
  WORKTREE_TRASH_SWEEP_FALLBACK_MS
} from './desktop-core-deferred-maintenance'
import { logStartupMilestone } from '../startup/diagnostics/startup-diagnostics'
import { TOPO_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { repairDuplicatePtyPanesOnStart } from '../runtime/terminal/identity/moved-pane-owner-rekey'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { installHookStatusSessionTabsRepublish } from '../agent-hooks/runtime/hook-status-session-tabs-republish'
import { installRepoMaintenanceIdleGate } from '../workspaces/catalog/repo-maintenance-idle-gate'
import { recoverPendingSkillTransactionsLazy } from '../skills/transaction-state/lazy-skill-transaction-startup-recovery'
import { initCohortClassifier } from '../telemetry/cohort-classifier'
import { initOnboardingCohortClassifier } from '../telemetry/onboarding-cohort-classifier'
import { StatsCollector } from '../stats/collector'
import { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import { feedAgentSessionStats } from '../stats/agent-session-stats-feed'
import { feedPRRefreshStats } from '../stats/pr-refresh-stats-feed'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

<<<<<<< HEAD
export type DesktopCorePaths = {
  userData: string
  home: string
  isPackaged: boolean
}

/** What the composing process supplies: native effects and facts the core cannot own. */
export type DesktopCoreNative = {
  isQuitting(): boolean
  isNativeUpdateInstallUnderWay(): boolean
  isServeMode(): boolean
  servedTopoProfileId(): string | undefined
  openExternal(url: string): Promise<void>
  /** Power, presence, awake, telemetry and hang observers, started right after removal records load. */
  startObservers(): void
  getWorkingAgentCount(): number
  startUsageBackend(history: UsageWorktreeHistory): {
    claudeUsage: AutomationUsageClient
    codexUsage: AutomationUsageClient
  }
  desktopHost: RuntimeDesktopHostPorts
  createAgentBrowserBridge(
    onTabsChanged: (worktreeId?: string) => void
  ): Promise<AgentBrowserBridge>
  configureBrowserAutomation(executeRpc: BrowserClientPageAutomationRpc): void
  afterFirstWindowShown(task: () => void, fallbackMs: number): void
  /** Speech warmup, theme sync and theme source, at their place after core's deferred maintenance. */
  startThemeAndSpeech(fallbackMs: number): void
  /** Child-process crash sampling, registered before the duplicate-pane repair await. */
  startCrashObservers(): void
}

export type DesktopCoreComposition = {
  store: Store
  paths: DesktopCorePaths
  native: DesktopCoreNative
  /** Runs at process quit; the composing process decides when that is. */
  registerCleanup: (cleanup: () => void) => void
}
=======
import type {
  DesktopCoreComposition,
  DesktopCoreNative,
  DesktopCorePaths
} from './desktop-core-composition-types'
export type { DesktopCoreComposition, DesktopCoreNative, DesktopCorePaths }
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32

function startCoreObservers(core: DesktopCore, store: Store, deps: DesktopCoreComposition): void {
  const { native, paths } = deps
  core.uninstallRepoMaintenanceIdleGate = installRepoMaintenanceIdleGate({
    isQuitting: native.isQuitting,
    getWorkingAgentCount: native.getWorkingAgentCount,
    getActiveAgentWorktreeIds: native.getMaintenanceActiveWorktreeIds,
    getRepoPathById: (repoId) => store.getRepo(repoId)?.path
  })
  core.uninstallHookStatusRepublish = installHookStatusSessionTabsRepublish(
    agentHookServer,
    () => core.runtime
  )
  core.skillTransactionRecovery = recoverPendingSkillTransactionsLazy(
    join(paths.userData, 'skill-installs')
  )
  void core.skillTransactionRecovery
    .then((report) => {
      const { scanned, recovered, failures, truncated } = report as {
        scanned: number
        recovered: number
        failures: { code: string }[]
        truncated: boolean
      }
      if (scanned || failures.length || truncated) {
        console.info('[skills] startup transaction recovery:', {
          scanned,
          recovered,
          failures: failures.map((failure) => failure.code),
          truncated
        })
      }
    })
    .catch((error) => console.warn('[skills] startup transaction recovery failed:', error))
  // Hydrate repo count before IPC/window tracking; cohort classification reads it synchronously.
  initCohortClassifier(store)
  initOnboardingCohortClassifier(store)
  core.stats = new StatsCollector()
  feedAgentSessionStats(core.stats, agentHookServer)
  feedPRRefreshStats(core.stats, () => store.getRepos())
  const usageWorktrees = new UsageWorktreeHistory(
    store,
    join(getCanonicalUserDataPath(), 'topo-usage-worktree-history.json')
  )
  core.usageWorktreeHistory = usageWorktrees
  const usage = native.startUsageBackend(usageWorktrees)
  core.claudeUsage = usage.claudeUsage
  core.codexUsage = usage.codexUsage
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
  const runtime = initializeMainProcessRuntime(core, {
    store,
    stats: core.stats!,
    userDataPath: paths.userData,
    isPackaged: paths.isPackaged,
    servedTopoProfileId: native.servedTopoProfileId(),
    desktopHost: native.desktopHost,
    registerCleanup: deps.registerCleanup
  })
  if (!native.isServeMode()) {
    // Converted only by the desktop quit.
    runtime.allowOrchestrationDbConversion()
  }
  core.rendererCheckpoint = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.quitResumeRecordsFor(session),
    TOPO_LAYOUT_OWNER_IS_MAIN
      ? (session, partition) => runtime.shutdownReconnectFactsFor(session, partition)
      : undefined
  )
  core.automations = createRuntimeAutomationService({
    store,
    runtime,
    claudeUsage: core.claudeUsage!,
    codexUsage: core.codexUsage!,
    // Remote clients mirror schedules; only server processes execute remote_host_service ownership.
    allowRemoteHostScheduling: native.isServeMode(),
    // A macOS update closes windows long before will-quit.
    isHostQuitting: () => native.isQuitting() || native.isNativeUpdateInstallUnderWay()
  })
  configureRuntimeServices(core, runtime, {
    store,
    userDataPath: paths.userData,
    isPackaged: paths.isPackaged
  })
  installFirstWorkRenameHookSubscription(firstWorkRenameDeps(store, runtime))
  installAgentTurnWorktreeActivity()
  installExternalWorktreeLineageAdoption(runtime, () => store)
  await initializeMainProcessPlugins(core, store)
  startBrowserAutomation(core, runtime, native, paths.userData)
  let releaseProviderMaintenance: () => void = () => {}
  const providerMaintenanceReady = new Promise<void>((resolve) => {
    releaseProviderMaintenance = resolve
  })
  registerDeferredDesktopCoreServices(
    core,
    runtime,
    store,
    native.isQuitting,
    providerMaintenanceReady
  )
  scheduleDeferredMaintenance(runtime, store, deps, () => releaseProviderMaintenance())
  native.startThemeAndSpeech(WORKTREE_TRASH_SWEEP_FALLBACK_MS)
  void providerMaintenanceReady.then(async () => {
    const [{ startCodexStateDbBackfillRecoveryInBackground }, { getTopoManagedCodexHomePath }] =
      await Promise.all([
        import('../codex/history/index/codex-state-db-backfill-recovery'),
        import('../codex/configuration/homes/codex-home-paths')
      ])
    startCodexStateDbBackfillRecoveryInBackground(getTopoManagedCodexHomePath())
  })
  // Grok's, Cursor's and Droid's own MCP files follow the host list.
  void providerMaintenanceReady.then(async () => {
    const { startMcpAgentFileSync } = await import('../mcp-servers/agent-files/mcp-agent-file-sync')
    deps.registerCleanup(startMcpAgentFileSync())
  })
  if (process.platform === 'linux') {
    void providerMaintenanceReady
      .then(() => (native.isQuitting() ? null : import('../theme/external-palette-watcher')))
      .then((mod) => {
        if (mod && !native.isQuitting()) {
          const { dispose } = mod.startLinuxExternalPaletteWatcher(store, { home: paths.home })
          deps.registerCleanup(dispose)
        }
      })
  }
  // Register launch reconciliation now; defer background probes and scratch cleanup until first paint.
  startCodexHooks({
    startAfter: providerMaintenanceReady,
    pathReady: paths.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve(),
    isEnabled: () => isAgentStatusHooksEnabledForAgent(store.getSettings(), 'codex'),
    resolveLaunchHome: () => {
      if (!core.codexRuntimeHome) {
        throw new Error('Codex runtime home service is not initialized')
      }
      return core.codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnly()
    }
  })
  if (shouldInstallManagedHooks(!paths.isPackaged)) {
    reconcileStartupManagedAgentHooks({
      getSettings: () => store.getSettings(),
      isQuitting: native.isQuitting,
      shouldHydrateShellPath: paths.isPackaged
    })
  }
  native.startCrashObservers()
  // Await duplicate-pane repair behind queued writes; all later phases must read the repaired tree.
  if (TOPO_LAYOUT_OWNER_IS_MAIN) {
    await repairDuplicatePtyPanesOnStart(store, runtime)
  }
  logStartupMilestone('services-initialized')
}
