/* eslint-disable max-lines -- Why: composition wires every startup observer and service in one place; splitting it would scatter the wiring order that startup depends on. */
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getOwnedAgentBrowserSocketDirectory } from '../browser/agent-browser/helper-process/agent-browser-process-environment'
import type { DesktopCore } from './desktop-core'
import type { Store } from '../persistence/loading-store/store'
import type { AutomationUsageClient } from '../../shared/backend/backend-service-contract'
import type { TerminalSideEffectBatch } from '../../shared/terminal/output/terminal-side-effect-facts'
import type { RuntimeDesktopWindowStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import type { BrowserClientPageAutomationRpc } from '../browser/client-pages/execution/browser-client-page-automation-runtime'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { BrowserExpectedUrlMismatch } from '../../shared/browser/client-hosting/browser-expected-url'
import { BrowserClientPageCommandError } from '../browser/client-pages/execution/browser-client-page-command-failure'
import { startCodexHooks } from '../codex/hooks/reconciliation/codex-hook-reconcile'
import { hydrateAgentCliShellPath } from '../agent-hooks/installation/local-agent-cli-presence'
// oxfmt-ignore
import { isAgentStatusHooksEnabledForAgent, isAgentStatusHooksSwitchedOnForAgent } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { reconcileStartupManagedAgentHooks } from '../agent-hooks/installation/managed-agent-hook-startup'
// oxfmt-ignore
import { ensureAgentHookBirthProof, runAfterAgentHookBirthProof } from '../agent-hooks/installation/agent-hook-birth-proof'
import { shouldInstallManagedHooks } from '../startup/configure-process'
import { installFirstWorkRenameHookSubscription } from '../agent-hooks/first-work/first-work-rename-hook-subscription'
import { installAgentTurnWorktreeActivity } from '../agent-hooks/runtime/agent-turn-worktree-activity'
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
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { repairDuplicatePtyPanesOnStart } from '../runtime/terminal/identity/moved-pane-owner-rekey'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../runtime/rpc/methods/eager-rpc-method-registry'
import { agentHookServer } from '../agent-hooks/server/agent-hook-server'
import { installHookStatusSessionTabsRepublish } from '../agent-hooks/runtime/hook-status-session-tabs-republish'
import { startCodaSessionTitleWatcher } from '../coda/session-title-bridge'
import { installRepoMaintenanceIdleGate } from '../workspaces/catalog/repo-maintenance-idle-gate'
import { recoverPendingSkillTransactionsLazy } from '../skills/transaction-state/lazy-skill-transaction-startup-recovery'
import { initCohortClassifier } from '../telemetry/cohort-classifier'
import { initOnboardingCohortClassifier } from '../telemetry/onboarding-cohort-classifier'
import { StatsCollector } from '../stats/collector'
import { UsageWorktreeHistory } from '../usage/worktree-attribution/usage-worktree-history'
import { feedAgentSessionStats } from '../stats/agent-session-stats-feed'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'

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
  servedOrcaProfileId(): string | undefined
  openExternal(url: string): Promise<void>
  /** Power, presence, awake, telemetry and hang observers, started right after removal records load. */
  startObservers(): void
  getWorkingAgentCount(): number
  startUsageBackend(history: UsageWorktreeHistory): {
    claudeUsage: AutomationUsageClient
    codexUsage: AutomationUsageClient
  }
  getDesktopWindowStatus(): RuntimeDesktopWindowStatus
  sendTerminalSideEffects(batch: TerminalSideEffectBatch): void
  attachBrowserHost(runtime: OrcaRuntimeService): void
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

function startCoreObservers(core: DesktopCore, store: Store, deps: DesktopCoreComposition): void {
  const { native, paths } = deps
  core.uninstallRepoMaintenanceIdleGate = installRepoMaintenanceIdleGate({
    isQuitting: native.isQuitting,
    getWorkingAgentCount: native.getWorkingAgentCount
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
      const result = report as {
        scanned: number
        recovered: number
        failures: { code: string }[]
        truncated: boolean
      }
      if (result.scanned || result.failures.length || result.truncated) {
        console.info('[skills] startup transaction recovery:', {
          scanned: result.scanned,
          recovered: result.recovered,
          failures: result.failures.map((failure) => failure.code),
          truncated: result.truncated
        })
      }
    })
    .catch((error) => console.warn('[skills] startup transaction recovery failed:', error))
  // Hydrate repo count before IPC/window tracking; cohort classification reads it synchronously.
  initCohortClassifier(store)
  initOnboardingCohortClassifier(store)
  // Coda -> Orca: live renames from Coda's /rename extension update the workspace label.
  core.uninstallCodaSessionTitleWatcher = startCodaSessionTitleWatcher({
    getProviderSessionSourceRowsForSessionId: (sessionId) =>
      agentHookServer.getProviderSessionSourceRowsForSessionId(sessionId),
    getWorktreeMeta: (worktreeId) => store.getWorktreeMeta(worktreeId),
    setWorktreeMeta: (target, meta) => store.setWorktreeMeta(target, meta),
    notifyWorktreesChanged: (repoId) =>
      core.runtime?.notifyWorktreesChangedForRemoteClients(repoId),
    getFolderWorkspace: (folderWorkspaceId) => store.getFolderWorkspace?.(folderWorkspaceId),
    updateFolderWorkspace: (folderWorkspaceId, meta) =>
      store.updateFolderWorkspace?.(folderWorkspaceId, meta),
    notifyFolderWorkspaceChanged: () => core.runtime?.notifyFolderWorkspaceChanged(),
    logger: { warn: (message, meta) => console.warn('[coda-title-bridge]', message, meta ?? '') }
  })
  core.stats = new StatsCollector()
  feedAgentSessionStats(core.stats, agentHookServer)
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
  runtime.setAgentBrowserBridgeLoader(() =>
    native.createAgentBrowserBridge((worktreeId) =>
      runtime.notifyMobileSessionTabsChanged(worktreeId)
    )
  )
  // Reclaim browser daemons orphaned by prior crashes/SIGKILL without loading the bridge when empty.
  void sweepOrphanedAgentBrowserSessionsIfPresent(userDataPath, () =>
    runtime.ensureAgentBrowserBridge()
  )
  const dispatcher = new RpcDispatcher({ runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  native.configureBrowserAutomation(async (method, params, agent, signal) => {
    const response = await dispatcher.dispatch(
      { id: randomUUID(), authToken: 'local-browser-client-automation', method, params },
      // Why: the cursor, glow and tab badge key off an agent caller; relayed people are not one.
      { signal, caller: agent ? LOCAL_CLI_RPC_CALLER : DESKTOP_RPC_CALLER }
    )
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
  runtime.setEmulatorBridgeLoader(async () => {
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
  const runtime = initializeMainProcessRuntime(core, {
    store,
    stats: core.stats!,
    userDataPath: paths.userData,
    isPackaged: paths.isPackaged,
    servedOrcaProfileId: native.servedOrcaProfileId(),
    getDesktopWindowStatus: native.getDesktopWindowStatus,
    sendTerminalSideEffects: native.sendTerminalSideEffects,
    attachBrowserHost: native.attachBrowserHost,
    registerCleanup: deps.registerCleanup
  })
  if (!native.isServeMode()) {
    // Converted only by the desktop quit.
    runtime.allowOrchestrationDbConversion()
  }
  core.rendererCheckpoint = createRendererShutdownCheckpointService(
    store,
    (session) => runtime.quitResumeRecordsFor(session),
    ORCA_LAYOUT_OWNER_IS_MAIN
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
    const [{ startCodexStateDbBackfillRecoveryInBackground }, { getOrcaManagedCodexHomePath }] =
      await Promise.all([
        import('../codex/history/index/codex-state-db-backfill-recovery'),
        import('../codex/configuration/homes/codex-home-paths')
      ])
    startCodexStateDbBackfillRecoveryInBackground(getOrcaManagedCodexHomePath())
  })
  // Grok's, Cursor's and Droid's own MCP files follow the host list.
  void providerMaintenanceReady.then(async () => {
    const { startMcpAgentFileSync } = await import('../mcp-servers/agent-files/mcp-agent-file-sync')
    deps.registerCleanup(startMcpAgentFileSync())
  })
  // Register launch reconciliation now; defer background probes and scratch cleanup until first paint.
  const birthProof = ensureAgentHookBirthProof(store, paths.userData)
  startCodexHooks({
    startAfter: birthProof?.then(() => providerMaintenanceReady) ?? providerMaintenanceReady,
    pathReady: paths.isPackaged ? hydrateAgentCliShellPath() : Promise.resolve(),
    isEnabled: () => isAgentStatusHooksEnabledForAgent(store.getSettings(), 'codex'),
    shouldWarmAnswer: () => isAgentStatusHooksSwitchedOnForAgent(store.getSettings(), 'codex'),
    resolveLaunchHome: () => {
      if (!core.codexRuntimeHome) {
        throw new Error('Codex runtime home service is not initialized')
      }
      return core.codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnly()
    }
  })
  if (shouldInstallManagedHooks(!paths.isPackaged)) {
    runAfterAgentHookBirthProof(birthProof, () => {
      void reconcileStartupManagedAgentHooks({
        getSettings: () => store.getSettings(),
        isQuitting: native.isQuitting,
        shouldHydrateShellPath: paths.isPackaged
      })
    })
  }
  native.startCrashObservers()
  // Await duplicate-pane repair behind queued writes; all later phases must read the repaired tree.
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    await repairDuplicatePtyPanesOnStart(store, runtime)
  }
  logStartupMilestone('services-initialized')
}
