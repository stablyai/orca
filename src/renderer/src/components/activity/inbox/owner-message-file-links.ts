// Where the file paths in an agent's message open: its workspace's folder on the computer the workspace is on,
// so another computer's same-id workspace never answers for it.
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
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

type State = Parameters<typeof resolveNativeChatFileLinkContextForOwner>[0] &
  Parameters<typeof resolveNativeChatTabDirectoryResolution>[0] &
  Pick<AppState, (typeof FILE_LINK_CONTEXT_INPUT_KEYS)[number]>

function resolveOnHost(
  state: State,
  worktreeId: string,
  hostId: ExecutionHostId
): NativeChatFileLinkContext | null {
  const host = parseExecutionHostId(hostId)
  // No chat tab owns the text: the workspace's own folder, not a chat's pinned one.
  const directory = resolveNativeChatTabDirectoryResolution(state, '', worktreeId, hostId)
  if (directory.status === 'resolved') {
    return {
      worktreeId,
      worktreePath: directory.directory,
      hostId,
      // A task's agent starts in the task folder, so its relative paths begin there.
      ...(directory.taskFolderRoot ? { pathBase: directory.taskFolderRoot } : {}),
      // This computer's own runtime serves its SSH workspaces too.
      runtimeEnvironmentId: host?.kind === 'runtime' ? host.environmentId : null
    }
  }
  // A paired web window's server resolves as a chat does.
  return isWebClientLocation()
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
  /** The workspace's computer; null while no single one owns it, so nothing links. */
  hostId: ExecutionHostId | null
): NativeChatFileLinkContext | null {
  const select = useMemo(
    () =>
      worktreeId && hostId
        ? createOwnerMessageFileLinkContextSelector(worktreeId, hostId)
        : noContext,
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
