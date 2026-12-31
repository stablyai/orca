import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type { AgentLaunchChoice } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { DirectWorkItemLaunchResult } from '@/lib/workspace/creation/work-item/direct-work-item-setup'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { Repo } from '#shared/repository/repo-types'
import type { SelectedSourceControlActionRecipe } from '#shared/source-control/ai/recipes/source-control-action-selection'
import type {
  SourceControlActionRecipe,
  SourceControlLaunchActionId
} from '#shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiWriteTarget } from '#shared/source-control/ai/settings/source-control-ai-recipe-save'
import type { LaunchSource } from '#shared/telemetry/schemas/telemetry-property-schemas'

export type RunSourceControlAgentActionStartArgs = {
  selectedAgent: TuiAgent
  trimmedCommandInput: string
  /** Deliberate surface operations remain distinct from saved route preferences. */
  launchChoice?: AgentLaunchChoice
  recipe: SelectedSourceControlActionRecipe
  saveTargetValue: string
  actionId: SourceControlLaunchActionId
  repoId?: string | null
  agentLaunchPreferences?: AgentLaunchPreferences
  repo: Pick<Repo, 'id' | 'sourceControlAi' | 'connectionId' | 'executionHostId'> | null
  worktreeId?: string | null
  groupId?: string | null
  placementWorkspaceId?: string
  initialCwd?: string
  promptDelivery: 'auto-submit' | 'draft' | 'submit-after-ready'
  launchPlatform?: NodeJS.Platform
  launchSource: LaunchSource
  recoveryContext?: RuntimeGitContext | null
  signal?: AbortSignal
  onCreateAccepted?: () => void
  onStart?: (args: {
    signal?: AbortSignal
    onCreateAccepted?: () => void
    onFailureNotified?: () => void
    agentLaunchPreferences?: AgentLaunchPreferences
    agent: TuiAgent
    commandInput: string
    /** Omitted when CLI arguments do not apply, so the launch resolves the global setting. */
    agentArgs?: string
    actionAgentArgs?: string
    /** The action's saved choice, on either route. */
    sessionOptions?: Readonly<Record<string, string>>
    chatSessionOptions?: Readonly<Record<string, string>>
    preferredSurface?: 'chat'
    launchChoice?: AgentLaunchChoice
    sessionOptionsYieldToAgentArgs?: true
  }) => DirectWorkItemLaunchResult | Promise<DirectWorkItemLaunchResult>
  onSaveAgentDefault?: (
    target: SourceControlAiWriteTarget,
    actionId: SourceControlLaunchActionId,
    recipe: SourceControlActionRecipe
  ) => void | Promise<void>
  /** Tab creation permits reversible bookkeeping; irreversible host writes belong in onLaunched after prompt delivery. */
  onLaunchAccepted?: () => void
  /** Fires when a launch that already reported onLaunchAccepted failed to deliver its prompt. */
  onLaunchAborted?: () => void
  onLaunched?: (backgroundWorkspaceId?: string) => void
  onClose: () => void
}
