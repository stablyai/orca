import { registerAgentCliConsent } from '../runtime/host-runtime-capabilities'
import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { getOwnedAgentBrowserSocketDirectory } from '../browser/agent-browser/helper-process/agent-browser-process-environment'
import type { DesktopCore } from './desktop-core'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { AgentBrowserBridge } from '../browser/agent-browser/agent-browser-bridge'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import {
  DESKTOP_RPC_CALLER,
  LOCAL_CLI_RPC_CALLER
} from '../runtime/rpc/callers/rpc-caller-identity'
import { BrowserExpectedUrlMismatch } from '../../shared/browser/client-hosting/browser-expected-url'
import { BrowserClientPageCommandError } from '../browser/client-pages/execution/browser-client-page-command-failure'
import { startCodexHooks } from '../codex/hooks/reconciliation/codex-hook-reconcile'
import { hydrateAgentCliShellPath } from '../agent-hooks/installation/local-agent-cli-presence'
import { isAgentStatusHooksEnabledForAgent } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { reconcileStartupManagedAgentHooks } from '../agent-hooks/installation/managed-agent-hook-startup'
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
import { startCoreObservers } from './desktop-core-observer-startup'

import type {
  DesktopCoreComposition,
  DesktopCoreNative,
  DesktopCorePaths
} from './desktop-core-composition-types'
export type { DesktopCoreComposition, DesktopCoreNative, DesktopCorePaths }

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
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    await repairDuplicatePtyPanesOnStart(store, runtime)
  }
  registerAgentCliConsent(runtime, store)
  runtime.agentCliAutoUpdate().activate()
  logStartupMilestone('services-initialized')
}
