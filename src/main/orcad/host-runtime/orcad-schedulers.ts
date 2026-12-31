import { registerAgentCliConsent } from '../../runtime/host-runtime-capabilities'
import {
  agentCliAutoUpdate,
  disposeAgentCliAutoUpdate
} from '../../runtime/construction/runtime-agent-cli-auto-update'
import type { AutomationService } from '../../automations/automation-service'
import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startWorkspaceCleanupRunner } from '../../workspaces/cleanup/workspace-cleanup-runner-startup'
import { getWorkspaceCleanupRunner } from '../../workspaces/cleanup/workspace-cleanup-runner-registry'
import {
  isOrcadAutomationRunning,
  orcadHasEnabledAutomation,
  startOrcadAutomations
} from './orcad-automations'
import type { OrcadUsageClients } from './orcad-usage-service'

/** The host's own background jobs: automation schedules and workspace cleanup rules. */
export function startOrcadSchedulers(
  runtime: OrcaRuntimeService,
  store: Store,
  usage: OrcadUsageClients,
  registerCleanup: (cleanup: () => void) => void,
  allowRemoteHostScheduling: boolean,
  onTelemetryTick: (() => unknown) | undefined,
  desktopCore?: 'initial' | 'replacement'
): { automations: AutomationService } {
  const automations = startOrcadAutomations(
    runtime,
    store,
    usage,
    registerCleanup,
    allowRemoteHostScheduling,
    onTelemetryTick
  )
  const cleanupRunner = startWorkspaceCleanupRunner(runtime, store)
  registerCleanup(() => cleanupRunner?.stop())
  registerAgentCliConsent(runtime, store, desktopCore !== undefined)
  void store.parts.metadata.gcStaleWorktreeMeta().catch((error) => {
    console.warn('[worktrees] Failed to collect stale worktree metadata:', error)
  })
  agentCliAutoUpdate(runtime).activate(desktopCore === 'replacement')
  registerCleanup(() => disposeAgentCliAutoUpdate(runtime))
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
