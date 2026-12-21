import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { TerminalFileOpenDeps } from '@/components/terminal-pane/links/files/terminal-file-open-deps'
import { nativeChatPathBase } from '../../../../../../shared/native-chat/file-access/native-chat-path-base'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../../../lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '../../../../store/types'
import type { NativeChatWebLinkSourceResolver } from './use-native-chat-link-actions'
import type { WorktreeRuntimeOwnerState } from '../../../../lib/workspace/ownership/worktree-runtime-owner-state'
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
  /** The host the files were selected on, for a context whose caller names one (the Inbox). */
  hostId?: ExecutionHostId
  /** The chat's own tab (terminal or agent-session); editor opens place beside its group. */
  sourceTabId?: string
  /** Where relative paths resolve when not worktreePath: a group member's own folder, a
   *  multi-repo Task Folder root, or the sub-folder an adopted chat runs in. Opens stay in worktreeId. */
  pathBase?: string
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
  'repos',
  'settings',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'folderWorkspaces',
  'projectGroups',
  'restoredRuntimeHostIdByWorkspaceSessionKey',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'removedRuntimeEnvironmentIds',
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
      state.unifiedTabsByWorktree,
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

type WorkspaceFileLinkState = Readonly<
  Pick<AppState, (typeof FILE_LINK_CONTEXT_INPUT_KEYS)[number]>
>

/** A workspace's own file-link context on `hostId`, for text no chat tab owns (the Inbox): paths resolve from its folder there. */
export function createWorkspaceFileLinkContextSelector(
  worktreeId: string,
  hostId: ExecutionHostId
) {
  let inputs: unknown[] | null = null
  let context: NativeChatFileLinkContext | null = null
  return (state: WorkspaceFileLinkState) => {
    const next = FILE_LINK_CONTEXT_INPUT_KEYS.map((key) => state[key])
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      context = workspaceContext(state, worktreeId, hostId)
    }
    return context
  }
}

// No tab: the workspace's directory, not a chat's pinned folder.
function workspaceContext(
  state: WorkspaceFileLinkState,
  worktreeId: string,
  hostId: ExecutionHostId
): NativeChatFileLinkContext | null {
  const resolved = resolveNativeChatFileLinkContextForOwner(state, '', worktreeId, hostId)
  return (
    resolved && {
      worktreeId: resolved.worktreeId,
      worktreePath: resolved.worktreePath,
      runtimeEnvironmentId: resolved.runtimeEnvironmentId,
      hostId: LOCAL_EXECUTION_HOST_ID
    }
  )
}

export function resolveNativeChatFileLinkContextForOwner(
  state: Omit<NativeChatFileLinkState, 'tabsByWorktree'>,
  terminalTabId: string,
  worktreeId: string | null,
  hostId?: ExecutionHostId
): NativeChatFileLinkContext | null {
  if (!worktreeId) {
    return null
  }
  const directory = resolveNativeChatTabDirectoryResolution(
    state,
    terminalTabId,
    worktreeId,
    hostId
  )
  if (directory.status !== 'resolved') {
    return null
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
    runtimeEnvironmentId: runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId, hostId),
    sourceTabId: terminalTabId,
    ...(pathBase ? { pathBase } : {})
  }
}
