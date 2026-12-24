import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { useMemo } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { wslMovedChatHostWorkspace } from '@/store/repos/wsl-moved-chat-host-workspace'
import { useWslHostHold, type WslHostHold } from '@/runtime/hosts/wsl/use-wsl-host-hold'
import { useRuntimeFileListForWorktree } from '@/components/file-actions/quick-open/quick-open-file-list'
import { rankQuickOpenFilesWithHistory } from '@/components/file-actions/quick-open/quick-open-history-ranking'
import { useQuickOpenHistory } from '@/lib/files/search/quick-open-file-history'
import { worktreeHostFoldsUnicodeSpellings } from '@/runtime/hosts/platform/worktree-host-folds-unicode-spellings'
import { chatWorkspaceByTabId as findTerminalTabWorktreeId } from '../../../../lib/agent-session/tab-identity/structured-chat-tab-index'
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { withFolderPaths } from '../../../../../../shared/quick-open/quick-open-folder-paths'

const MENTION_FILE_LIMIT = 20
const NO_FILES: readonly string[] = []

export type NativeChatMentionFiles = {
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
  // A moved project's old workspace lists nothing; its files are the WSL host's.
  const [movedWorktreeId, movedEnvironmentId] = useAppStoreFields(
    ['wslMovedProjects', 'runtimeEnvironments'],
    useShallow((state) => {
      const onHost = chatWorktreeId ? wslMovedChatHostWorkspace(state, chatWorktreeId) : null
      return [onHost?.worktreeId ?? null, onHost?.environment.id ?? null]
    })
  )
  const worktreeId = movedWorktreeId ?? chatWorktreeId
  const hostHold = useWslHostHold(movedEnvironmentId)
  const worktreePath = workspaceFileRoot(useFileListWorktree(worktreeId))
  const history = useQuickOpenHistory(worktreeId, worktreePath)
  const list = useRuntimeFileListForWorktree({
    enabled: enabled && hostHold === null,
    worktreeId,
    query: query ?? '',
    recentPaths: history
  })
  const failed = list.loadError !== null

  return useMemo(
    () => ({
      files:
        query === null
          ? NO_FILES
          : rankQuickOpenFilesWithHistory(query, withFolderPaths(list.files), history, () =>
              worktreeHostFoldsUnicodeSpellings(worktreeId, worktreePath)
            )
              .slice(0, MENTION_FILE_LIMIT)
              .map((item) => item.path),
      loading: list.loading,
      failed,
      hostHold
    }),
    [failed, history, hostHold, list.files, list.loading, query, worktreeId, worktreePath]
  )
}
