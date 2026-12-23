import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import { rankQuickOpenFilesWithHistory } from '@/components/file-actions/quick-open/quick-open-history-ranking'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import {
  chatWorkspaceByTabId as findTerminalTabWorktreeId,
  workspaceTabById
} from '../../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { withFolderPaths } from '../../../../../../shared/quick-open/quick-open-folder-paths'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  resolveRuntimePath
} from '../../../../../../shared/file-access/cross-platform-path'
import { resolveNativeChatTabDirectory } from '../../pane/routing/native-chat-tab-directory'
import { nativeChatOpenFileMentionPaths } from './native-chat-open-file-mentions'

const MENTION_FILE_LIMIT = 20
const NO_FILES: readonly string[] = []

function mentionPathKey(path: string, root: string | null): string {
  return normalizeRuntimePathForComparison(
    root
      ? resolveRuntimePath(root, path, isWindowsAbsolutePathLike(root) ? 'windows' : 'posix')
      : path
  )
}

export type NativeChatMentionFiles = {
  /** Open files first, then workspace results; external files are absolute, folders end in `/`. */
  files: readonly string[]
  openFileCount?: number
  loading: boolean
  failed: boolean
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
  const worktreeId = useAppStoreKey('tabsByWorktree', (tabsByWorktree) =>
    enabled
      ? (structuredWorktreeId ?? findTerminalTabWorktreeId(tabsByWorktree, terminalTabId))
      : null
  )
  const worktreePath = workspaceFileRoot(useFileListWorktree(worktreeId))
  const chatRoot = useAppStore((state) =>
    worktreeId
      ? resolveNativeChatTabDirectory(
          state,
          terminalTabId,
          worktreeId,
          workspaceTabById(state.unifiedTabsByWorktree[worktreeId], terminalTabId)?.executionHostId
        )
      : null
  )
  const history = useQuickOpenHistory(worktreeId, worktreePath)
  const list = useRuntimeFileListForWorktree({
    enabled,
    worktreeId,
    query: query ?? '',
    recentPaths: history
  })
  const failed = list.loadError !== null
  const openFiles = useAppStore(
    useShallow((state) =>
      enabled ? nativeChatOpenFileMentionPaths(state, terminalTabId, worktreeId) : NO_FILES
    )
  )

  return useMemo(() => {
    if (query === null) {
      return { files: NO_FILES, openFileCount: 0, loading: list.loading, failed }
    }
    const foldsUnicode = () => worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath)
    const openMatches = rankQuickOpenFilesWithHistory(query, openFiles, history, foldsUnicode)
      .slice(0, MENTION_FILE_LIMIT)
      .map((item) => item.path)
    const openPaths = new Set(openMatches.map((path) => mentionPathKey(path, chatRoot)))
    // A retained floating chat stays pinned when its workspace's listing directory changes.
    const absoluteListingRoot =
      worktreePath &&
      chatRoot &&
      normalizeRuntimePathForComparison(worktreePath) !==
        normalizeRuntimePathForComparison(chatRoot)
        ? worktreePath
        : null
    const workspaceMatches = rankQuickOpenFilesWithHistory(
      query,
      withFolderPaths(list.files),
      history,
      foldsUnicode
    )
      .filter((item) => !openPaths.has(mentionPathKey(item.path, worktreePath)))
      .slice(0, MENTION_FILE_LIMIT - openMatches.length)
      .map((item) => {
        if (!absoluteListingRoot) {
          return item.path
        }
        const absolutePath = resolveRuntimePath(
          absoluteListingRoot,
          item.path,
          isWindowsAbsolutePathLike(absoluteListingRoot) ? 'windows' : 'posix'
        )
        return item.path.endsWith('/') ? `${absolutePath}/` : absolutePath
      })
    return {
      files: [...openMatches, ...workspaceMatches],
      openFileCount: openMatches.length,
      loading: list.loading,
      failed
    }
  }, [chatRoot, failed, history, list.files, list.loading, openFiles, query, worktreeId, worktreePath])
}
