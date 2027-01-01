import type { AppState } from '@/store/types'
import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { readAgentLaunchChoice } from '@/lib/agent-session/launch/inventory/host-chat-program'
import { resolveSourceControlActionRecipe } from '#shared/source-control/ai/source-control-ai-operation-policy'
import type {
  SourceControlActionId,
  SourceControlActionRecipe
} from '#shared/source-control/ai/recipes/source-control-ai-actions'
import {
  pickSourceControlLaunchAgent,
  readSourceControlLaunchRecipeAgentId
} from '#shared/source-control/ai/source-control-launch-agent-selection'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentDetectionTarget } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import type {
  AgentMenuRowsTarget,
  NewTabAgentMenuModel
} from '@/lib/agent-session/launch/new-tab/new-tab-agent-menu-model'
import type { resolveAgentMenuSelection } from '@/lib/agent-session/launch/routing/agent-menu-selection'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import type { AgentLaunchSurface } from '@/lib/agent-session/launch/routing/agent-session-launch-plan'
import { resolveSourceControlActionPreferredSurface } from '#shared/source-control/ai/recipes/source-control-action-launch-preferences'
import {
  findRepoOfTwinSafeWorktree,
  repoMatchesHostIdentity
} from '@/store/repos/repo-host-identity'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

/** The workspace a Source Control agent picker lists rows for, and the host whose agents it reads. */
export type SourceControlAgentRows = {
  target: string | AgentMenuRowsTarget
  detectionTarget: AgentDetectionTarget | undefined
}

/** A launch into a workspace the repo does not have yet, named the way the create dialog names it. */
export function sourceControlRepoAgentRows(
  repo: Pick<Repo, 'id' | 'kind' | 'connectionId' | 'executionHostId'> | null
): SourceControlAgentRows {
  if (!repo) {
    // Why: no project row means no owning host to ask, so its rows stay unavailable.
    return { target: { workspace: { kind: 'git-worktree' } }, detectionTarget: undefined }
  }
  const executionHostId = getRepoExecutionHostId(repo)
  const host = parseExecutionHostId(executionHostId)
  return {
    target: {
      workspace: {
        kind: isFolderRepo(repo) ? 'folder' : 'git-worktree',
        repoId: repo.id,
        executionHostId
      }
    },
    // A paired server answers for its own projects; this client never stands in for it.
    detectionTarget:
      host?.kind === 'runtime'
        ? { kind: 'runtime', environmentId: host.environmentId }
        : host?.kind === 'ssh'
          ? { kind: 'ssh', connectionId: host.targetId }
          : { kind: 'local' }
  }
}

/**
 * What a pick saves: a surface only where the agent had a chat row, i.e. the user really chose
 * between its chat and its CLI. A plain-mode or CLI-only row saves nothing, so the action keeps
 * following the agent's settings route if chats become available later.
 */
export function savedSurfaceForPick(
  model: NewTabAgentMenuModel,
  agent: TuiAgent,
  surface: AgentLaunchSurface | undefined,
  entry?: AgentPickerEntry
): AgentLaunchSurface | undefined {
  const hadChoice =
    entry?.agent === agent
      ? entry.surfaces.includes('chat') && entry.surfaces.includes('terminal')
      : model.state === 'settled' &&
        model.rows.some((row) => row.agent === agent && row.kind === 'chat')
  return hadChoice ? surface : undefined
}

/** Editing waits for host facts, not for the saved agent to become launchable. */
export function sourceControlAgentPickerSelection(
  model: NewTabAgentMenuModel,
  selection: ReturnType<typeof resolveAgentMenuSelection>
): ReturnType<typeof resolveAgentMenuSelection> {
  return {
    ...selection,
    ready:
      model.state === 'settled' &&
      (model.detection.detectedIds !== null ||
        model.detection.detectionFailed ||
        model.detection.needsServerUpdate)
  }
}

/** Button gates and execution use the same recipe and preserve strict saved Checks choices. */
export function resolveChecksActionAgent(
  state: AppState,
  actionId: SourceControlActionId,
  repoId: string | undefined,
  workspace: ProspectiveWorkspace,
  detected: readonly TuiAgent[] | null,
  preferences?: AgentLaunchPreferences,
  capturedRecipe?: SourceControlActionRecipe
): TuiAgent | null {
  const policy = preferences ?? state.settings
  const repo = repoId
    ? (() => {
        const worktree = workspace.worktreeId
          ? workspace.executionHostId
            ? state.getKnownWorktreeById?.(
                workspace.worktreeId,
                parseExecutionHostId(workspace.executionHostId)?.id
              )
            : findFirstIndexedWorktree(selectWorktreesByRepo(state), workspace.worktreeId)
          : undefined
        if (worktree) {
          return findRepoOfTwinSafeWorktree(state.repos, worktree)
        }
        const hostId =
          workspace.executionHostId ??
          (workspace.runtimeEnvironmentId
            ? toRuntimeExecutionHostId(workspace.runtimeEnvironmentId)
            : undefined)
        const matches = state.repos.filter((entry) => entry.id === repoId)
        return hostId
          ? matches.find((entry) => repoMatchesHostIdentity(entry, repoId, hostId))
          : matches.length === 1
            ? matches[0]
            : undefined
      })()
    : undefined
  const recipe =
    capturedRecipe ?? resolveSourceControlActionRecipe({ settings: state.settings, repo, actionId })
  const savedAgent = readSourceControlLaunchRecipeAgentId(recipe)
  const usable = (agent: TuiAgent): boolean =>
    isTuiAgentEnabled(agent, policy?.disabledTuiAgents) &&
    (detected?.includes(agent) === true ||
      readAgentLaunchChoice(
        state,
        agent,
        workspace,
        detected,
        resolveSourceControlActionPreferredSurface(recipe, agent)
      ).chatEligibility !== 'no')
  if (savedAgent && actionId === 'fixChecks') {
    return usable(savedAgent) ? savedAgent : null
  }
  return pickSourceControlLaunchAgent({
    savedAgent,
    defaultAgent: policy?.defaultTuiAgent,
    detectedAgents: [...(detected ?? [])],
    disabledAgents: policy?.disabledTuiAgents,
    chosenOpensAsChat: usable
  })
}
