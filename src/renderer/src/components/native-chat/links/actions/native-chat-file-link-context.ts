import type { TerminalFileOpenDeps } from '@/components/terminal-pane/links/files/terminal-file-open-deps'
import { nativeChatPathBase } from '../../../../../../shared/native-chat/file-access/native-chat-path-base'
import {
  getKnownExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '../../../../lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '../../../../store/types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WslMovedChatFolder } from './wsl-moved-chat-folder'
import type { NativeChatWebLinkSourceResolver } from './use-native-chat-link-actions'
import {
  workspaceOwnerKeys,
  type WorktreeRuntimeOwnerState
} from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { findNativeChatMovedCheckout } from '../../pane/routing/native-chat-moved-checkout'
import {
  resolveNativeChatSessionFolder,
  resolveNativeChatTabDirectoryResolution,
  type NativeChatTabDirectoryState
} from '../../pane/routing/native-chat-tab-directory'

import { createNativeChatTabOwnerSelector } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'

export type NativeChatFileLinkContext = {
  worktreeId: string
  worktreePath: string
  runtimeEnvironmentId: string | null
  hostId?: ExecutionHostId
  /** The chat's own tab (terminal or agent-session); editor opens place beside its group. */
  sourceTabId?: string
  /** Where relative paths resolve when not worktreePath: a group member's own folder, a
   *  multi-repo Task Folder root, the sub-folder an adopted chat runs in, or the folder a chat moved
   *  from another workspace still runs in. Opens stay in worktreeId. */
  pathBase?: string
  /** An item view's bot: opens in the window that shows the bot's workspace when another does. */
  openInOwnerWindow?: TerminalFileOpenDeps['openInOwnerWindow']
  openWebInOwnerWindow?: (url: string) => boolean
  resolveWebLinkSource?: NativeChatWebLinkSourceResolver
  /** A chat kept here after its project moved to a WSL host: the fields above name the host's copy. */
  wslMove?: WslMovedChatFolder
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

  const sessionFolder = resolveNativeChatSessionFolder(state, terminalTabId, worktreeId)
  const movedCheckout = findNativeChatMovedCheckout(
    state,
    terminalTabId,
    worktreeId,
    hostId ?? getKnownExecutionHostIdForWorktree(state, worktreeId)
  )
  const pathBase = movedCheckout
    ? sessionFolder
    : nativeChatPathBase(worktreePath, sessionFolder, directory.taskFolderRoot)
  const host = parseExecutionHostId(hostId)
  return {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId: host
      ? host.kind === 'runtime'
        ? host.environmentId
        : null
      : runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId),
    ...(host ? { hostId: host.id } : { sourceTabId: terminalTabId }),
    ...(pathBase ? { pathBase } : {})
  }
}
