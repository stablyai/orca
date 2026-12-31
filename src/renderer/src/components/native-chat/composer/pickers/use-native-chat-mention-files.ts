import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { useMemo } from 'react'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import { getKnownExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useWslHostHold, type WslHostHold } from '@/runtime/hosts/wsl/use-wsl-host-hold'
import { FILE_LINK_CONTEXT_INPUT_KEYS } from '../../links/actions/native-chat-file-link-context'
import { findNativeChatMovedCheckout } from '../../pane/routing/native-chat-moved-checkout'
import { useWslMovedChatFileLinkContext } from '../../links/actions/wsl-moved-chat-file-link-context'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import { rankQuickOpenFilesWithHistory } from '@/components/file-actions/quick-open/quick-open-history-ranking'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { chatWorkspaceByTabId as findTerminalTabWorktreeId } from '../../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { withFolderPaths } from '#shared/quick-open/quick-open-folder-paths'

const MENTION_FILE_LIMIT = 20
const NO_FILES: readonly string[] = []

export type NativeChatMentionFiles = {
  conversations?: ReadonlyMap<string, AiVaultSession>
  historyFailed?: boolean
  /** Workspace-relative paths, best match first; a folder's ends in `/`. */
  files: readonly string[]
  loading: boolean
  failed: boolean
  /** The files are on a WSL host that must start first. */
  hostHold?: WslHostHold | null
}

/** `query` is null while no `@` token is open. */
export function useNativeChatMentionFiles(args: {
  query: string | null
  terminalTabId: string
  structuredWorktreeId?: string
}): NativeChatMentionFiles {
  const { query, terminalTabId, structuredWorktreeId } = args
  const enabled = query !== null
  // Closed is the common state, so the tab scan only runs while a token is open.
  const chatWorktreeId = useAppStoreKey('tabsByWorktree', (tabsByWorktree) =>
    enabled
      ? (structuredWorktreeId ?? findTerminalTabWorktreeId(tabsByWorktree, terminalTabId))
      : null
  )
  const moved = useWslMovedChatFileLinkContext(terminalTabId)
  const hostHold = useWslHostHold(enabled ? (moved?.runtimeEnvironmentId ?? null) : null)
  // The agent reads a picked path from its own folder, so only that same folder's files fit.
  const movedWorktreeId =
    moved && moved.worktreePath === moved.wslMove?.hostRoot ? moved.worktreeId : null
  const heldElsewhere = useAppStoreFieldsWhen(
    enabled,
    [
      'unifiedTabsByWorktree',
      'structuredSessionLaunchDirectoryByTabId',
      ...FILE_LINK_CONTEXT_INPUT_KEYS
    ],
    (state) =>
      chatWorktreeId
        ? findNativeChatMovedCheckout(
            state,
            terminalTabId,
            chatWorktreeId,
            getKnownExecutionHostIdForWorktree(state, chatWorktreeId)
          )
        : null,
    null
  )
  const worktreeId = moved
    ? enabled
      ? movedWorktreeId
      : null
    : (heldElsewhere?.id ?? chatWorktreeId)
  const folderHostId = moved ? undefined : heldElsewhere?.hostId
  const worktreePath = workspaceFileRoot(useFileListWorktree(worktreeId, folderHostId))
  const history = useQuickOpenHistory(worktreeId, worktreePath)
  const list = useRuntimeFileListForWorktree({
    enabled: enabled && hostHold === null,
    worktreeId,
    folderHostId,
    query: query ?? '',
    recentPaths: history,
    whenCapped: 'search-local-host'
  })
  const failed = list.loadError !== null
  const hostMatches = list.hostSearch?.matches ?? NO_FILES
  const hostSearchPending = list.hostSearch?.pending === true

  return useMemo(() => {
    const files =
      query === null
        ? NO_FILES
        : rankQuickOpenFilesWithHistory(
            query,
            withFolderPaths(list.files),
            history,
            () => worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath),
            withFolderPaths(hostMatches)
          )
            .slice(0, MENTION_FILE_LIMIT)
            .map((item) => item.path)
    return {
      files,
      loading: list.loading || (hostSearchPending && files.length === 0),
      failed,
      hostHold
    }
  }, [
    failed,
    history,
    hostHold,
    hostMatches,
    hostSearchPending,
    list.files,
    list.loading,
    query,
    worktreeId,
    worktreePath
  ])
}
