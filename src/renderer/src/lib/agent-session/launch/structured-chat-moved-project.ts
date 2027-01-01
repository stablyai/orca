// A chat refused in a WSL folder opened from Windows can never start once a WSL host owns the project.

import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AppState } from '@/store/types'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { nativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { stageNativeChatDraftFile } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { movedProjectForKey, wslMovedProjectOnHost } from '@/store/repos/wsl-moved-projects'
import { wslMovedPathInDistro } from '@/store/repos/wsl-moved-project-host-row'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { reportAgentWorkspaceActivation } from '@/lib/workspace/activation/worktree-activation-outcome'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { windowsDrivePathToLinux } from '#shared/file-access/wsl-paths'
import {
  isAbsoluteChatPath,
  nativeChatTextAttachmentParts
} from '#shared/native-chat/attachments/native-chat-text-attachment-references'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { withAgentCopyOption } from '#shared/agent-launch/catalog/agent-copies'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import type { WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import type { StructuredLaunchFailure } from './structured-agent-session-launch-failure'
import { launchAgentInNewTabWithOutcome } from './new-tab/launch-agent-in-new-tab'
import { moveStructuredAgentLaunchDraft } from './structured-agent-session-launch-draft'
import { readStructuredAgentLaunchRecord } from './structured-agent-session-launch-persistence'
import { getStructuredLaunchStateBySessionId } from './structured-agent-session-launch-state-store'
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

/** A known reason of another kind keeps its own notice. The Move reloads the window, which drops
 *  the reason; then only where the chat runs tells the kept chat from the host's. */
export function chatRefusedForWslFolder(
  { lifecycle, failure }: { lifecycle: string | null; failure?: StructuredLaunchFailure | null },
  runsOnThisComputer: boolean
): boolean {
  if (lifecycle !== 'failed') {
    return false
  }
  if (!failure) {
    return runsOnThisComputer
  }
  const { details, hostReason } = failure
  return (
    hostReason === 'wsl' ||
    (details !== undefined && 'wslOffline' in details && details.wslOffline !== undefined)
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
  const inDistro = oldPath ? wslMovedPathInDistro(oldPath, project.distro) : null
  // Windows drives ignore case, also as the distro mounts them.
  const onDrive = oldPath ? windowsDrivePathToLinux(oldPath)?.toLowerCase() : undefined
  for (const worktree of selectWorktreesByRepo(state)[project.id] ?? []) {
    const hostId = worktreeOwnerHostIds(worktree).find(onHost)
    if (
      hostId &&
      (worktree.path === inDistro || (onDrive && worktree.path.toLowerCase() === onDrive))
    ) {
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

/** This computer's files the text attaches by path; a folder can't be uploaded, so it stays a path. */
async function filesNamedInText(text: string): Promise<string[]> {
  const paths = nativeChatTextAttachmentParts(
    text,
    true,
    (path) => isAbsoluteChatPath(path) && !path.startsWith('/')
  ).flatMap((part) => (part.path ? [part.path] : []))
  const files = await Promise.all(
    paths.map((filePath) =>
      window.api.fs.stat({ filePath, access: userNamedFileAccess() }).then(
        (stat) => (stat.isDirectory ? [] : [filePath]),
        () => []
      )
    )
  )
  return files.flat()
}

/** What stands in a chat's message box goes to the chat it continues as, on another host. */
export async function moveChatDraft(
  destination: Parameters<typeof findStructuredLaunchTab>[0],
  oldSessionId: string
): Promise<void> {
  // A draft still being read would look empty here and be deleted once it is.
  if (!(await nativeChatComposerDraftsLoaded())) {
    return
  }
  const oldScope = structuredAgentSessionDraftScopeKey(oldSessionId)
  const files = await filesNamedInText(readNativeChatComposerDraft(oldScope).text)
  // Closed while it started: the draft would land where nobody sees it.
  if (!findStructuredLaunchTab(destination)) {
    return
  }
  const { images, pastedTextFiles = {} } = readNativeChatComposerDraft(oldScope)
  moveStructuredAgentLaunchDraft(destination, oldScope)
  // The old chat read these in place; the host can only read them once sending uploads them.
  const newScope = structuredAgentSessionDraftScopeKey(destination.sessionId)
  for (const path of [
    ...images.flatMap((image) => (image.path && !image.connectionId ? [image.path] : [])),
    ...Object.values(pastedTextFiles),
    ...files
  ]) {
    stageNativeChatDraftFile(newScope, path)
  }
}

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
    const original =
      getStructuredLaunchStateBySessionId(sessionId)?.intent.params ??
      readStructuredAgentLaunchRecord(sessionId)
    const launch = launchAgentInNewTabWithOutcome({
      agent,
      sessionOptions: withAgentCopyOption<string>(undefined, original?.agentCopy),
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
    await moveChatDraft(destination, sessionId)
  } finally {
    opening.delete(sessionId)
  }
}
