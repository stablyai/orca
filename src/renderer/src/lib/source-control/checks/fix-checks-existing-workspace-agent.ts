import { toast } from 'sonner'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { ensureAgentLaunchPreferences } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { resolveChecksActionAgent } from '@/lib/source-control/ai/source-control-agent-picker'
import { acquireAgentLaunchChoices } from '../../agent-session/launch/inventory/host-chat-program-acquisition'
import { ensureDetectedAgentsForWorktree } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import { worktreeLaunchWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { agentTabLaunchStore } from '@/lib/agent-session/launch/new-tab/launch-agent-execution-context'
import { readSourceControlLaunchRecipeAgentId } from '../../../../../shared/source-control/ai/source-control-launch-agent-selection'
import { useAppStore } from '@/store/index'
import type { SourceControlActionRecipe } from '../../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { translate } from '@/i18n/i18n'

export async function pickExistingWorktreeAgent(
  { id: worktreeId, repoId }: { id: string; repoId: string },
  recipe: SourceControlActionRecipe,
  workspaceExecutionHostId?: ExecutionHostId
): Promise<TuiAgent | null> {
  const workspace = worktreeLaunchWorkspace(worktreeId)
  const getState = () => {
    const state = useAppStore.getState()
    return state.activeWorktreeId === worktreeId &&
      state.activeWorkspaceExecutionHostId === workspaceExecutionHostId
      ? state
      : agentTabLaunchStore(state, { worktreeId, workspaceExecutionHostId })
  }
  const pendingPreferences = ensureAgentLaunchPreferences(getState(), workspace)
  const detect = () =>
    ensureDetectedAgentsForWorktree(
      getState(),
      worktreeId,
      async () =>
        readSourceControlLaunchRecipeAgentId(recipe) ?? (await pendingPreferences).defaultTuiAgent
    )
  const [choices, preferences] = await Promise.all([
    acquireAgentLaunchChoices(workspace, detect, undefined, false, getState),
    pendingPreferences
  ])
  const agent = resolveChecksActionAgent(
    getState(),
    'fixChecks',
    repoId,
    workspace,
    choices.detected,
    preferences,
    recipe
  )
  if (!agent) {
    const savedAgent = readSourceControlLaunchRecipeAgentId(recipe)
    toast.error(
      savedAgent
        ? translate(
            'auto.lib.fix.checks.agent.launch.4c7f783a7a',
            'Saved checks agent is not available on this workspace host.'
          )
        : translate(
            'auto.lib.fix.checks.agent.launch.2ebf794906',
            'No enabled AI agent was detected on this workspace host.'
          )
    )
  }
  return agent
}
