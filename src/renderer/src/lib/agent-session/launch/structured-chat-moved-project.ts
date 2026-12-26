// A chat refused in a WSL folder opened from Windows can never start once a WSL host owns the project.

import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { movedProjectForKey, wslMovedProjectOnHost } from '@/store/repos/wsl-moved-projects'
import { wslMovedPathInDistro } from '@/store/repos/wsl-moved-project-host-row'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import type { WslMovedProject } from '../../../../../shared/wsl-move/wsl-moved-project'
import type { StructuredLaunchFailure } from './structured-agent-session-launch-failure'
import { launchAgentInNewTabWithOutcome } from './new-tab/launch-agent-in-new-tab'
import { adoptAgentSessionLaunchVerdict } from './routing/agent-session-launch-plan'

type MovedChatCatalog = Pick<
  AppState,
  | 'wslMovedProjects'
  | 'runtimeEnvironments'
  | 'worktreesByRepo'
  | 'folderWorkspaces'
  | 'projectGroups'
>

/** Flat so a shallow-compared selector can return it. */
export type MovedProjectChat = {
  distro: string
  /** The same workspace on the WSL host; absent while that host does not list it. */
  workspaceKey?: string
  hostId?: ExecutionHostId
}

/** Where a chat of this workspace can run now; null while its project was not moved. */
export function readMovedProjectChat(
  state: MovedChatCatalog,
  workspaceKey: string | null | undefined
): MovedProjectChat | null {
  const project = workspaceKey ? movedProjectForKey(state.wslMovedProjects, workspaceKey) : null
  return workspaceKey && project
    ? { distro: project.distro, ...workspaceOnWslHost(state, project, workspaceKey) }
    : null
}

// Only this computer refuses this way, so the failure also tells the kept chat from the host's.
export function chatRefusedForWslFolder({
  lifecycle,
  failure
}: {
  lifecycle: string | null
  failure?: StructuredLaunchFailure | null
}): boolean {
  const details = failure?.details
  return (
    lifecycle === 'failed' &&
    (failure?.hostReason === 'wsl' ||
      (details !== undefined && 'wslOffline' in details && details.wslOffline !== undefined))
  )
}

function workspaceOnWslHost(
  state: MovedChatCatalog,
  project: WslMovedProject,
  workspaceKey: string
): { workspaceKey: string; hostId: ExecutionHostId } | null {
  const onHost = (hostId: ExecutionHostId): boolean =>
    wslMovedProjectOnHost(project, state.runtimeEnvironments, hostId) !== null
  if (project.kind === 'folder') {
    for (const folder of selectFolderWorkspaces(state)) {
      const hostId = getFolderWorkspaceHostId(folder, state.projectGroups)
      if (folder.id === project.id && onHost(hostId)) {
        return { workspaceKey: folderWorkspaceKey(folder.id), hostId }
      }
    }
    return null
  }
  const oldPath = splitWorktreeIdForFilesystem(workspaceKey)?.worktreePath
  const path = oldPath ? wslMovedPathInDistro(oldPath, project.distro) : null
  if (path === null) {
    return null
  }
  for (const worktree of selectWorktreesByRepo(state)[project.id] ?? []) {
    const hostId = worktreeOwnerHostIds(worktree).find(onHost)
    if (hostId && worktree.path === path) {
      return { workspaceKey: worktree.id, hostId }
    }
  }
  return null
}

export function movedProjectChatText(
  { distro }: MovedProjectChat,
  t: Translate = translate
): string {
  return t(
    'components.native-chat.movedProjectChat.text',
    'This project moved to the {{distro}} host, so new chats start there.',
    { distro }
  )
}

/** Opens the same agent's chat on the host with this chat's draft; the user still sends it. */
export function movedProjectChatAction(
  { workspaceKey, hostId }: MovedProjectChat,
  { agent, sessionId }: { agent: string; sessionId: string },
  t: Translate = translate
): { label: string; primary: true; onClick: () => void } | undefined {
  if (!workspaceKey || !hostId || !isTuiAgent(agent)) {
    return undefined
  }
  return {
    label: t('components.native-chat.movedProjectChat.open', 'New chat there'),
    primary: true,
    onClick: () => {
      launchAgentInNewTabWithOutcome({
        agent,
        worktreeId: workspaceKey,
        workspaceExecutionHostId: hostId,
        agentSessionLaunchPlan: adoptAgentSessionLaunchVerdict({
          route: 'structured-native-chat',
          requestedSurface: 'chat',
          requestId: createNonSecureContextUuid(),
          agent,
          worktreeId: workspaceKey,
          executionHostId: hostId,
          draftFromScope: structuredAgentSessionDraftScopeKey(sessionId)
        }),
        beforeSurfaceOpen: () =>
          reportAgentWorkspaceActivation(
            activateAndRevealWorkspaceWithOutcome(workspaceKey, {
              executionHostId: hostId,
              providesInitialSurface: true
            }),
            agent
          )
      })
    }
  }
}
