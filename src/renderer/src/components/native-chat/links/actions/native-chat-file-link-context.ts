import type { TerminalFileOpenDeps } from '@/components/terminal-pane/links/files/terminal-file-open-deps'
import { nativeChatPathBase } from '../../../../../../shared/native-chat/file-access/native-chat-path-base'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../../../lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '../../../../store/types'
import {
  wslMovedChatHostWorkspace,
  wslMovedPathOnHost,
  wslMovedProjectOfChatWorkspace
} from '../../../../store/repos/wsl-moved-chat-host-workspace'
import type { WslMovedProject } from '../../../../../../shared/wsl-move/wsl-moved-project'
import type { NativeChatWebLinkSourceResolver } from './use-native-chat-link-actions'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectoryResolution,
  type NativeChatTabDirectoryState
} from '../../pane/routing/native-chat-tab-directory'

import {
  findNativeChatTabOwnerWorktreeId,
  createNativeChatTabOwnerSelector
} from '../../pane/ownership/native-chat-tab-owner'

export type NativeChatFileLinkContext = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
  /** The chat's own tab (terminal or agent-session); editor opens place beside its group. */
  sourceTabId?: string
  /** Where relative paths resolve when not worktreePath: a group member's own folder, a
   *  multi-repo Task Folder root, or the sub-folder an adopted chat runs in. Opens stay in worktreeId. */
  pathBase?: string
  /** The chat's project moved to a WSL host, which reads its old Windows paths by their Linux ones. */
  movedProject?: WslMovedProject
  /** The files are in another workspace than the chat, so only file links use this context. */
  filesOnly?: true
  /** An item view's bot: opens in the window that shows the bot's workspace when another does. */
  openInOwnerWindow?: TerminalFileOpenDeps['openInOwnerWindow']
  openWebInOwnerWindow?: (url: string) => boolean
  resolveWebLinkSource?: NativeChatWebLinkSourceResolver
}

export type NativeChatFileLinkState = Pick<
  AppState,
  | 'detectedWorktreesByRepo'
  | 'folderWorkspaces'
  | 'floatingWorkspacePath'
  | 'projectGroups'
  | 'repos'
  | 'settings'
  | 'tabsByWorktree'
  | 'worktreesByRepo'
> & {
  wslMovedProjects?: AppState['wslMovedProjects']
  runtimeEnvironments?: AppState['runtimeEnvironments']
  unifiedTabsByWorktree?: AppState['unifiedTabsByWorktree']
  structuredSessionLaunchDirectoryByTabId?: AppState['structuredSessionLaunchDirectoryByTabId']
}

export function resolveNativeChatFileLinkContext(
  state: NativeChatFileLinkState,
  terminalTabId: string
): NativeChatFileLinkContext | null {
  return resolveNativeChatFileLinkContextForOwner(
    state,
    terminalTabId,
    findNativeChatTabOwnerWorktreeId(state, terminalTabId)
  )
}

type FileLinkContextInputState = WorktreeRuntimeOwnerState & NativeChatTabDirectoryState

// Every field the directory and owner resolvers read.
export const FILE_LINK_CONTEXT_INPUT_KEYS = [
  ...workspaceOwnerKeys,
  'floatingWorkspacePath'
] as const satisfies readonly (keyof FileLinkContextInputState)[]

type UnlistedInput = Exclude<
  keyof FileLinkContextInputState,
  | (typeof FILE_LINK_CONTEXT_INPUT_KEYS)[number]
  | 'unifiedTabsByWorktree'
  | 'structuredSessionLaunchDirectoryByTabId'
>

// Fails to compile when either state type gains a key not listed above; deeper resolver types are not checked.
const allInputsListed: [UnlistedInput] extends [never] ? true : UnlistedInput = true

void allInputsListed

export function createNativeChatFileLinkContextSelector(tabId: string) {
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  let inputs: unknown[] | null = null
  let context: NativeChatFileLinkContext | null = null
  // Hidden chats still subscribe, so unrelated store writes must not re-resolve directory/owner.
  return (state: NativeChatFileLinkState & Partial<FileLinkContextInputState>) => {
    const owner = selectOwner(state)
    const next = [
      owner,
      owner === null ? undefined : state.unifiedTabsByWorktree?.[owner],
      // Why: only this tab's pin; the bridge publishes one pin per write across every chat.
      state.structuredSessionLaunchDirectoryByTabId?.[tabId],
      ...FILE_LINK_CONTEXT_INPUT_KEYS.map((key) => state[key])
    ]
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      context = resolveNativeChatFileLinkContextForOwner(state, tabId, owner)
    }
    return context
  }
}

export function resolveNativeChatFileLinkContextForOwner(
  state: Omit<NativeChatFileLinkState, 'tabsByWorktree'>,
  terminalTabId: string,
  worktreeId: string | null
): NativeChatFileLinkContext | null {
  if (!worktreeId) {
    return null
  }
  const directory = resolveNativeChatTabDirectoryResolution(state, terminalTabId, worktreeId)
  const movedProject = wslMovedProjectOfChatWorkspace(state, worktreeId)
  if (directory.status !== 'resolved') {
    return movedProject && movedFileLinkContext(state, terminalTabId, worktreeId, movedProject)
  }
  const worktreePath = directory.directory

  const pathBase = nativeChatPathBase(
    worktreePath,
    resolveNativeChatSessionFolder(state, terminalTabId, worktreeId),
    directory.taskFolderRoot
  )
  return {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId),
    sourceTabId: terminalTabId,
    ...(pathBase ? { pathBase } : {}),
    ...(movedProject ? { movedProject } : {})
  }
}

/** The chat's tab is in no workspace of the host, so it names no source tab to open beside. */
function movedFileLinkContext(
  state: Omit<NativeChatFileLinkState, 'tabsByWorktree'>,
  tabId: string,
  oldWorktreeId: string,
  movedProject: WslMovedProject
): NativeChatFileLinkContext | null {
  const onHost = wslMovedChatHostWorkspace(state, oldWorktreeId)
  if (!onHost) {
    return null
  }
  const { environment, worktreeId, worktreePath } = onHost
  const folder = resolveNativeChatSessionFolder(state, tabId, oldWorktreeId)
  const pathBase = nativeChatPathBase(
    worktreePath,
    folder && wslMovedPathOnHost(movedProject, folder)
  )
  return {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId: environment.id,
    ...(pathBase ? { pathBase } : {}),
    movedProject,
    filesOnly: true
  }
}
