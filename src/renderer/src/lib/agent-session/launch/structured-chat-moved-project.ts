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
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import type { WslMovedProject } from '../../../../../shared/wsl-move/wsl-moved-project'
import type { StructuredLaunchFailure } from './structured-agent-session-launch-failure'
import { launchAgentInNewTabWithOutcome } from './new-tab/launch-agent-in-new-tab'
import { moveStructuredAgentLaunchDraft } from './structured-agent-session-launch-draft'
import { findStructuredLaunchTab } from './structured-agent-session-launch-surface'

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

/** The new chat's button, for the same agent; undefined while the host doesn't list the workspace. */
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
    onClick: () => void openMovedProjectChat({ workspaceKey, hostId, agent, sessionId })
  }
}

const opening = new Set<string>()

/** The old chat keeps its draft until the host has started the new one; the user still sends it. */
export async function openMovedProjectChat({
  workspaceKey,
  hostId,
  agent,
  sessionId
}: {
  workspaceKey: string
  hostId: ExecutionHostId
  agent: TuiAgent
  sessionId: string
}): Promise<void> {
  if (opening.has(sessionId)) {
    return
  }
  opening.add(sessionId)
  try {
    const launch = launchAgentInNewTabWithOutcome({
      agent,
      worktreeId: workspaceKey,
      workspaceExecutionHostId: hostId,
      requestedSurface: 'chat',
      selectedExecutionHostId: hostId,
      requestId: createNonSecureContextUuid(),
      beforeSurfaceOpen: () =>
        reportAgentWorkspaceActivation(
          activateAndRevealWorkspaceWithOutcome(workspaceKey, {
            executionHostId: hostId,
            providesInitialSurface: true
          }),
          agent
        )
    })
    const settled =
      launch && 'structuredSettlement' in launch ? await launch.structuredSettlement : null
    if (settled?.kind !== 'structured') {
      return
    }
    const destination = {
      sessionId: settled.sessionId,
      worktreeId: workspaceKey,
      executionHostId: hostId
    }
    // Closed while it started: the draft would land where nobody sees it.
    if (findStructuredLaunchTab(destination)) {
      moveStructuredAgentLaunchDraft(destination, structuredAgentSessionDraftScopeKey(sessionId))
    }
  } finally {
    opening.delete(sessionId)
  }
}
