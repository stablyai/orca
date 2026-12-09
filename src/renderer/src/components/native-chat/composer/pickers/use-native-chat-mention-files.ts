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
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { withFolderPaths } from '../../../../../../shared/quick-open/quick-open-folder-paths'
import { nativeChatOpenFileMentionPaths } from './native-chat-open-file-mentions'
import { resolveNativeChatTabDirectory } from '../../pane/routing/native-chat-tab-directory'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison,
  resolveRuntimePath
} from '../../../../../../shared/file-access/cross-platform-path'

const MENTION_FILE_LIMIT = 20
const NO_FILES: readonly string[] = []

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
  const worktreeId = useAppStore((state) =>
    enabled
      ? (structuredWorktreeId ?? findTerminalTabWorktreeId(state.tabsByWorktree, terminalTabId))
      : null
  )
  const worktreePath = useFileListWorktree(worktreeId)?.path ?? null
  const history = useQuickOpenHistory(worktreeId, worktreePath)
  const list = useRuntimeFileListForWorktree({
    enabled,
    worktreeId,
    query: query ?? '',
    recentPaths: history
  })
  const failed = list.loadError !== null
  const openFileRoot = useAppStore((state) => {
    if (!enabled || !worktreeId) {
      return null
    }
    const tab = workspaceTabById(state.unifiedTabsByWorktree[worktreeId], terminalTabId)
    return resolveNativeChatTabDirectory(state, terminalTabId, worktreeId, tab?.executionHostId)
  })
  const openFiles = useAppStore(
    useShallow((state) =>
      enabled ? nativeChatOpenFileMentionPaths(state, terminalTabId, worktreeId) : NO_FILES
    )
  )

  return useMemo(() => {
    if (query === null) {
      return { files: NO_FILES, openFileCount: 0, loading: list.loading, failed }
    }
    const openMatches = rankQuickOpenFilesWithHistory(query, openFiles, history)
      .slice(0, MENTION_FILE_LIMIT)
      .map((item) => item.path)
    const identity = (path: string, root: string | null) =>
      normalizeRuntimePathForComparison(
        root
          ? resolveRuntimePath(root, path, isWindowsAbsolutePathLike(root) ? 'windows' : 'posix')
          : path
      )
    const openPaths = new Set(openMatches.map((path) => identity(path, openFileRoot)))
    const workspaceMatches = rankQuickOpenFilesWithHistory(
      query,
      withFolderPaths(list.files),
      history
    )
      .filter((item) => !openPaths.has(identity(item.path, worktreePath)))
      .slice(0, MENTION_FILE_LIMIT - openMatches.length)
      .map((item) => item.path)
    return {
      files: [...openMatches, ...workspaceMatches],
      openFileCount: openMatches.length,
      loading: list.loading,
      failed
    }
  }, [failed, history, list.files, list.loading, openFileRoot, openFiles, query, worktreePath])
}
