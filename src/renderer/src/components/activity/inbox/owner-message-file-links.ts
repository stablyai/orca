// Where the file paths in an agent's message open: its workspace's folder on the computer that holds the
// message, so a paired server's same-id workspace never answers for this computer's, nor the reverse.
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import {
  FILE_LINK_CONTEXT_INPUT_KEYS,
  resolveNativeChatFileLinkContextForOwner,
  type NativeChatFileLinkContext
} from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { resolveNativeChatTabDirectoryResolution } from '@/components/native-chat/pane/routing/native-chat-tab-directory'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { mayResolveUnownedWorkspace } from './owner-message-place'

type State = Parameters<typeof resolveNativeChatFileLinkContextForOwner>[0] &
  Parameters<typeof resolveNativeChatTabDirectoryResolution>[0] &
  Pick<AppState, (typeof FILE_LINK_CONTEXT_INPUT_KEYS)[number]>

function resolveOnHost(
  state: State,
  worktreeId: string,
  hostId: ExecutionHostId
): NativeChatFileLinkContext | null {
  const server = hostId === LOCAL_EXECUTION_HOST_ID ? null : parseExecutionHostId(hostId)
  if (server && server.kind !== 'runtime') {
    return null
  }
  // No chat tab owns the text: the workspace's own folder, not a chat's pinned one.
  const directory = resolveNativeChatTabDirectoryResolution(state, '', worktreeId, hostId)
  if (directory.status === 'resolved') {
    return {
      worktreeId,
      worktreePath: directory.directory,
      hostId,
      // This computer's messages come from its own runtime, which serves its SSH workspaces too.
      runtimeEnvironmentId: server ? server.environmentId : null
    }
  }
  // An SSH workspace here, or a paired web window's server, resolves as a chat does; a server's never here.
  return mayResolveUnownedWorkspace(hostId)
    ? resolveNativeChatFileLinkContextForOwner(state, '', worktreeId)
    : null
}

function createOwnerMessageFileLinkContextSelector(worktreeId: string, hostId: ExecutionHostId) {
  let inputs: unknown[] | null = null
  let context: NativeChatFileLinkContext | null = null
  return (state: State): NativeChatFileLinkContext | null => {
    const next = FILE_LINK_CONTEXT_INPUT_KEYS.map((key) => state[key])
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      context = resolveOnHost(state, worktreeId, hostId)
    }
    return context
  }
}

const noContext = (): null => null

export function useOwnerMessageFileLinkContext(
  worktreeId: string | null,
  hostId: ExecutionHostId
): NativeChatFileLinkContext | null {
  const select = useMemo(
    () => (worktreeId ? createOwnerMessageFileLinkContextSelector(worktreeId, hostId) : noContext),
    [worktreeId, hostId]
  )
  return useAppStoreFields(
    [
      'tabsByWorktree',
      'unifiedTabsByWorktree',
      'structuredSessionLaunchDirectoryByTabId',
      ...FILE_LINK_CONTEXT_INPUT_KEYS
    ],
    useShallow(select)
  )
}
