import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { TerminalFileOpenDeps } from '@/components/terminal-pane/links/files/terminal-file-open-deps'
import { nativeChatPathBase } from '../../../../../../shared/native-chat/file-access/native-chat-path-base'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../../../lib/workspace/ownership/worktree-runtime-owner'
import type { AppState } from '../../../../store/types'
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
  /** The chat's own tab (terminal or agent-session); editor opens place beside its group. */
  sourceTabId?: string
  /** Where relative paths resolve when not worktreePath: a group member's own folder, a
   *  multi-repo Task Folder root, or the sub-folder an adopted chat runs in. Opens stay in worktreeId. */
  pathBase?: string
  /** An item view's bot: opens in the window that shows the bot's workspace when another does. */
  openInOwnerWindow?: TerminalFileOpenDeps['openInOwnerWindow']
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

export function createNativeChatFileLinkContextSelector(
  tabId: string,
  workspace?: string | null,
  executionHostId?: ExecutionHostId
) {
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  let inputs: unknown[] | null = null
  let context: NativeChatFileLinkContext | null = null
  // Hidden chats still subscribe, so unrelated store writes must not re-resolve directory/owner.
  return (state: NativeChatFileLinkState & Partial<FileLinkContextInputState>) => {
    const owner = workspace === undefined ? selectOwner(state) : workspace
    const next = [
      owner,
      state.unifiedTabsByWorktree,
      // Why: only this tab's pin; the bridge publishes one pin per write across every chat.
      state.structuredSessionLaunchDirectoryByTabId?.[tabId],
      ...FILE_LINK_CONTEXT_INPUT_KEYS.map((key) => state[key])
    ]
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      context = resolveNativeChatFileLinkContextForOwner(state, tabId, owner, executionHostId)
    }
    return context
  }
}

export function resolveNativeChatFileLinkContextForOwner(
  state: Omit<NativeChatFileLinkState, 'tabsByWorktree'>,
  terminalTabId: string,
  worktreeId: string | null,
  executionHostId?: ExecutionHostId
): NativeChatFileLinkContext | null {
  if (!worktreeId) {
    return null
  }
  const directory = resolveNativeChatTabDirectoryResolution(
    state,
    terminalTabId,
    worktreeId,
    executionHostId
  )
  if (directory.status !== 'resolved') {
    return null
  }
  const owner =
    executionHostId && resolveOwner(state, { workspaceId: worktreeId, hostId: executionHostId })
  if (owner && owner.kind !== 'resolved') {
    return null
  }
  const runtimeEnvironmentId = owner
    ? owner.owner.endpoint.kind === 'environment'
      ? owner.owner.endpoint.environmentId
      : null
    : runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  const worktreePath = directory.directory

  const pathBase = nativeChatPathBase(
    worktreePath,
    resolveNativeChatSessionFolder(state, terminalTabId, worktreeId),
    directory.taskFolderRoot
  )
  return {
    worktreeId,
    worktreePath,
    runtimeEnvironmentId,
    ...(terminalTabId ? { sourceTabId: terminalTabId } : {}),
    ...(pathBase ? { pathBase } : {})
  }
}
