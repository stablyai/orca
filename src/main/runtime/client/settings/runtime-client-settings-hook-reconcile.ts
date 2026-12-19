import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { AgentStatusHooksSettings } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { demandPendingAgentHookBirthProof } from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookReconcileSettings = AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
type AgentViewSettings = Parameters<ReturnType<typeof getClaudeAgentViewService>['reconcile']>[0]

/** Runs `run` directly when no birth proof is pending, or after the pending proof settles. */
export function afterBirthProof<T>(run: () => Promise<T>): () => Promise<T> {
  return () => {
    const birthProof = demandPendingAgentHookBirthProof()
    return birthProof ? birthProof.then(run) : run()
  }
}

/** Reconciles Agent View with `settings` when idle, or with fresh settings after a pending proof. */
export function reconcileAgentView(
  settings: AgentViewSettings,
  getLatestSettings: () => AgentViewSettings | undefined
): Promise<void> {
  const birthProof = demandPendingAgentHookBirthProof()
  if (!birthProof) {
    return getClaudeAgentViewService().reconcile(settings)
  }
  return birthProof.then(() =>
    getClaudeAgentViewService().reconcile(getLatestSettings() ?? settings)
  )
}

/** Which managed hooks a settings.update must reinstall: all of them, Hermes only, or none. */
export function settingsUpdateHookReconcile(
  before: HookReconcileSettings,
  after: HookReconcileSettings,
  updates: RuntimeClientSettingsUpdate
): 'all' | 'hermes' | null {
  if (
    // An explicit enable while already enabled is a repair request (`orca agent hooks on`), so a wiped hook config reinstalls.
    updates.agentStatusHooksEnabled === true ||
    (typeof updates.agentStatusHooksEnabled === 'boolean' &&
      (before.agentStatusHooksEnabled !== false) !== updates.agentStatusHooksEnabled) ||
    (updates.disabledTuiAgents !== undefined &&
      !haveSameDisabledTuiAgents(before.disabledTuiAgents, after.disabledTuiAgents))
  ) {
    return 'all'
  }
  // Older clients still save Arguments here.
  return hermesLaunchNeedsPlugin(before, after) ? 'hermes' : null
}
