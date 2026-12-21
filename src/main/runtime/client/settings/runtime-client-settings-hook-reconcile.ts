import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type { AgentLaunchProfileSettings } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import type { AgentStatusHooksSettings } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  pendingAgentHookBirthProof,
  runSyncOrAfterAgentHookBirthProof
} from '../../../agent-hooks/installation/agent-hook-birth-proof'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import type { RuntimeClientSettingsUpdate } from './runtime-client-settings-shape'

type HookReconcileSettings = AgentLaunchProfileSettings & NonNullable<AgentStatusHooksSettings>
type AgentViewSettings = Parameters<ReturnType<typeof getClaudeAgentViewService>['reconcile']>[0]

export const runAfterBirthProof = (run: () => Promise<void>): Promise<void> =>
  runSyncOrAfterAgentHookBirthProof(run)

export function reconcileAgentView(
  before: HookReconcileSettings & AgentViewSettings,
  after: HookReconcileSettings & AgentViewSettings,
  updates: RuntimeClientSettingsUpdate,
  store?: { getSettings?: () => AgentViewSettings } | null
): Promise<void> {
  const birthProof = pendingAgentHookBirthProof()
  if (!birthProof) {
    return getClaudeAgentViewService().reconcile(after)
  }
  const relevant =
    settingsUpdateHookReconcile(before, after, updates) === 'all' ||
    (updates.claudeSubagentNavigationEnabled !== undefined &&
      before.claudeSubagentNavigationEnabled !== after.claudeSubagentNavigationEnabled) ||
    before.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR !==
      after.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
  return relevant
    ? birthProof.then(() => getClaudeAgentViewService().reconcile(store?.getSettings?.() ?? after))
    : Promise.resolve()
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
