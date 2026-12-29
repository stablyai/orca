import { useMemo } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import {
  FILE_LINK_CONTEXT_INPUT_KEYS,
  resolveNativeChatFileLinkContextForOwner,
  type NativeChatFileLinkContext
} from '@/components/native-chat/links/actions/native-chat-file-link-context'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type State = Parameters<typeof resolveNativeChatFileLinkContextForOwner>[0] &
  Pick<AppState, (typeof FILE_LINK_CONTEXT_INPUT_KEYS)[number]>

const STATE_KEYS = [
  'tabsByWorktree',
  'unifiedTabsByWorktree',
  'structuredSessionLaunchDirectoryByTabId',
  ...FILE_LINK_CONTEXT_INPUT_KEYS
] as const

function createOwnerMessageFileLinkContextSelector(worktreeId: string, hostId: ExecutionHostId) {
  let inputs: unknown[] | null = null
  let context: NativeChatFileLinkContext | null = null
  return (state: State): NativeChatFileLinkContext | null => {
    const next = FILE_LINK_CONTEXT_INPUT_KEYS.map((key) => state[key])
    if (!inputs || next.some((input, index) => input !== inputs?.[index])) {
      inputs = next
      context =
        resolveNativeChatFileLinkContextForOwner(state, '', worktreeId, hostId) ??
        (isPairedWebClientWindow()
          ? resolveNativeChatFileLinkContextForOwner(state, '', worktreeId)
          : null)
    }
    return context
  }
}

const noContext = (): null => null

/** Paths in a message open in its workspace's folder on the computer holding it; null links nothing. */
export function useOwnerMessageFileLinkContext(
  worktreeId: string | null,
  hostId: ExecutionHostId | null
): NativeChatFileLinkContext | null {
  const select = useMemo(
    () =>
      worktreeId && hostId
        ? createOwnerMessageFileLinkContextSelector(worktreeId, hostId)
        : noContext,
    [worktreeId, hostId]
  )
  return useAppStoreFields(STATE_KEYS, useShallow(select))
}
