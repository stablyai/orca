// Bot home explorer state: pinned entries, summary bar counts, and Pin/Unpin handler for FileExplorer.
import { useCallback, useMemo } from 'react'
import { updateBotReporting } from '@/components/bots/settings-view/bot-update-reporting'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import type { DirCache } from '@/lib/files/explorer/file-explorer-types'
import type { Bot } from '#shared/bot-types'
import { togglePinnedHomeFile } from '#shared/bots/temp-files/bot-temp-files'
import {
  summarizeBotHomeTopLevelEntries,
  type BotHomeFilesSummary
} from '../tree/bot-home-file-grouping'

const EMPTY_PINNED_HOME_FILES: readonly string[] = []

type BotHomeExplorerState = {
  bot: Bot | null
  pinnedFiles: readonly string[] | null
  summary: BotHomeFilesSummary | null
  onTogglePin?: (entryName: string, nextPinned: boolean) => void
}

export function useBotHomeExplorer(input: {
  activeWorktreeId: string | null
  worktreePath: string | null
  displayRootPath: string | null
  shownDirCache: Record<string, DirCache>
  readOnly: boolean
}): BotHomeExplorerState {
  const { activeWorktreeId, worktreePath, displayRootPath, shownDirCache, readOnly } = input
  const activeBot = useBotForWorkspace(activeWorktreeId)
  const pinnedFiles =
    activeBot && worktreePath && displayRootPath === worktreePath
      ? (activeBot.pinnedHomeFiles ?? EMPTY_PINNED_HOME_FILES)
      : null
  const summary = useMemo(
    () =>
      pinnedFiles !== null && displayRootPath
        ? summarizeBotHomeTopLevelEntries(shownDirCache[displayRootPath]?.children, pinnedFiles)
        : null,
    [pinnedFiles, displayRootPath, shownDirCache]
  )
  const handleTogglePin = useCallback(
    (entryName: string, nextPinned: boolean) => {
      if (!activeBot || readOnly) {
        return
      }
      void updateBotReporting(activeBot, {
        pinnedHomeFiles: togglePinnedHomeFile(activeBot.pinnedHomeFiles, entryName, nextPinned)
      })
    },
    [activeBot, readOnly]
  )
  return {
    bot: activeBot,
    pinnedFiles,
    summary,
    onTogglePin: activeBot && !readOnly ? handleTogglePin : undefined
  }
}
