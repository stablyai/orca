import { toast } from 'sonner'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import { projectGroupIdFromRepoId } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { AgentSessionContinuationRequest } from '../../../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type {
  HandoffDestination,
  HandoffDestinations
} from '@/components/agent-session-continuation/HandoffDestinationPicker'
import { hostWorktreeTarget } from '../../../../../../shared/worktree/host-qualified-identity'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { useAppStore } from '@/store'
import { translate } from '@/i18n/i18n'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { findPendingWorktreeCreationId } from '@/lib/workspace/creation/pending-worktree-creation'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { findIndexedProjectGroupOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { aiVaultSessionOwnerWorkspaces } from '../session-list/ai-vault-session-worktree'
import { resolveAiVaultSessionLaunchTarget } from './ai-vault-session-launch-target'
import type { AiVaultSessionResumeTargetState } from './ai-vault-session-resume'

export type AiVaultHandoff = {
  session: Pick<AiVaultSession, 'executionHostId' | 'filePath'>
  request: AgentSessionContinuationRequest | null
  destination?: HandoffDestination | null
}

function handoffDestination(
  state: AiVaultSessionResumeTargetState,
  session: AiVaultHandoff['session'],
  workspace: Worktree
): HandoffDestination | null {
  if (
    workspace.isArchived ||
    workspace.isBare ||
    isWorktreeRetiredByRemoval(workspace) ||
    !workspace.path.trim() ||
    isTwinWorkspace(state, workspace.id)
  ) {
    return null
  }
  // A transcript must be readable on the destination host, even for agents that can resume by ID.
  const hostId = session.executionHostId
  if (getExecutionHostIdForWorktree(state, workspace.id) !== hostId) {
    return null
  }
  const target = resolveAiVaultSessionLaunchTarget({
    sessionFilePath: session.filePath,
    sessionExecutionHostId: hostId,
    targetWorktreeId: workspace.id,
    activeWorktreeId: null,
    targetState: state
  })
  if (target.status !== 'ready') {
    return null
  }
  const groupId = projectGroupIdFromRepoId(workspace.repoId)
  const repo = findIndexedRepoOwnerForHost(state.repos, workspace.repoId, hostId)
  if (repo?.hiddenAt != null) {
    return null
  }
  const project = groupId
    ? findIndexedProjectGroupOwner(state.projectGroups, groupId, hostId)?.name
    : repo?.displayName
  const name = resolveWorktreeDisplayName(workspace)
  return {
    worktreeId: workspace.id,
    path: workspace.path,
    label: project && project !== name ? `${project} / ${name}` : name
  }
}

// Agent detection may finish after the chosen folder moves or its owner changes.
function revealHandoffDestination(
  session: AiVaultHandoff['session'],
  destination: HandoffDestination,
  launchHostId: AiVaultSession['executionHostId'] | undefined
): boolean {
  const state = useAppStore.getState()
  const target = hostWorktreeTarget({ id: destination.worktreeId, hostId: session.executionHostId })
  const workspace = selectWorkspaceByHostTarget(state, target)
  if (
    launchHostId !== target.hostId ||
    findPendingWorktreeCreationId(state.pendingWorktreeCreations, target.id) ||
    !workspace ||
    workspace.path !== destination.path ||
    !handoffDestination(state, session, workspace)
  ) {
    toast.error(
      translate(
        'components.agentSessionContinuation.workspaceUnavailable',
        'This workspace is unavailable. Choose another destination.'
      )
    )
    return false
  }
  return (
    activateAndRevealWorkspace(target.id, {
      executionHostId: target.hostId,
      providesInitialSurface: true
    }) !== false
  )
}

export function aiVaultHandoffDestinations(
  state: AiVaultSessionResumeTargetState,
  { session, request, destination = null }: AiVaultHandoff,
  onChange: HandoffDestinations['onChange']
): HandoffDestinations | undefined {
  if (!request) {
    return undefined
  }
  const originalPath = request.initialCwd || request.workspacePath
  const workspaces = aiVaultSessionOwnerWorkspaces(
    getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    selectFolderWorkspaces(state)
  )
  const choices: HandoffDestination[] = []
  for (const workspace of workspaces) {
    if (workspace.id === request.worktreeId && workspace.path === originalPath) {
      continue
    }
    const choice = handoffDestination(state, session, workspace)
    if (choice) {
      choices.push(choice)
    }
  }
  if (!choices.length && !destination) {
    return undefined
  }
  const selected = choices.find(
    (choice) => choice.worktreeId === destination?.worktreeId && choice.path === destination.path
  )
  return {
    originalPath,
    choices: choices.sort((a, b) => a.label.localeCompare(b.label)),
    value: selected ?? destination,
    unavailable: !!destination && !selected,
    beforeOpen: destination
      ? (launchHostId) => revealHandoffDestination(session, destination, launchHostId)
      : undefined,
    onChange
  }
}
