import {
  agentCliAutoUpdate,
  disposeAgentCliAutoUpdate
} from '../../runtime/construction/runtime-agent-cli-auto-update'
import type { AutomationService } from '../../automations/automation-service'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startWorkspaceCleanupRunner } from '../../workspaces/cleanup/workspace-cleanup-runner-startup'
import { startPRStatusSyncRunner } from '../../workspaces/status-sync/pr-status-sync-runner'
import { getWorkspaceCleanupRunner } from '../../workspaces/cleanup/workspace-cleanup-runner-registry'
import {
  isOrcadAutomationRunning,
  orcadHasEnabledAutomation,
  startOrcadAutomations
} from './orcad-automations'
import type { OrcadUsageClients } from './orcad-usage-service'

/** The host's own background jobs: automation schedules, workspace cleanup rules and PR status sync. */
export function startOrcadSchedulers(
  runtime: OrcaRuntimeService,
  store: Store,
  usage: OrcadUsageClients,
  registerCleanup: (cleanup: () => void) => void,
  host?: {
    desktopProfile?: boolean
    windowRestoresTerminals?: boolean
    getAutomationTelemetryTick?: () => (() => unknown) | undefined
  }
): { automations: AutomationService } {
  const automations = startOrcadAutomations(
    runtime,
    store,
    usage,
    registerCleanup,
    !host?.desktopProfile,
    host?.getAutomationTelemetryTick?.()
  )
  const cleanupRunner = startWorkspaceCleanupRunner(runtime, store)
  registerCleanup(() => cleanupRunner?.stop())
  void store.parts.metadata.gcStaleWorktreeMeta().catch((error) => {
    console.warn('[worktrees] Failed to collect stale worktree metadata:', error)
  })
  agentCliAutoUpdate(runtime).activate(
    Boolean(host?.desktopProfile) && !host?.windowRestoresTerminals
  )
  registerCleanup(() => disposeAgentCliAutoUpdate(runtime))
  registerCleanup(startPRStatusSyncRunner(runtime, store))
  return { automations }
}

/** A cleanup run mid-removal must finish before idle exit, like a pending automation run. */
export function orcadSchedulersKeepHostBusy(runtime: OrcaRuntimeService, store: Store): boolean {
  return orcadHasEnabledAutomation(store) || isOrcadBackgroundJobRunning(runtime, store)
}

/** Work under way now; a schedule that only waits for its time doesn't count. */
export function isOrcadBackgroundJobRunning(runtime: OrcaRuntimeService, store: Store): boolean {
  return (
    agentCliAutoUpdate(runtime).loaded?.installing() === true ||
    isOrcadAutomationRunning(store) ||
    getWorkspaceCleanupRunner(runtime)?.isRunning() === true
  )
}
