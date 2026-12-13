import { useEffect, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import { basename } from '@/lib/path'
import type { Bot } from '../../../../../../shared/bot-types'
import { normalizeBotManagedFolders } from '../../../../../../shared/bots/bot-managed-folders'
import { isPathInsideOrEqual } from '../../../../../../shared/file-access/cross-platform-path'
import { useBotExplorerSelectedFolder } from './bot-explorer-folder-store'

export type BotExplorerFolderScope = {
  activeBot: Bot | null
  showsBotManagedFolders: boolean
  browsingManagedFolder: boolean
  selectedManagedFolder: string | null
  setSelectedManagedFolder: (folderPath: string | null) => void
  effectiveWorktreePath: string | null
  managedFolderDisplayName: string | null
  hasExpandedInRoot: (expanded: ReadonlySet<string>) => boolean
}

/** Coordinates bot-home vs user-added managed folders in the Bot Files sidebar, including watching and reveal switching. */
export function useBotExplorerFolderScope({
  activeWorktreeId,
  baseWorktreePath,
  isLocalHost,
  readOnly,
  rightSidebarOpen
}: {
  activeWorktreeId: string | null
  baseWorktreePath: string | null
  isLocalHost: boolean
  readOnly: boolean
  rightSidebarOpen: boolean
}): BotExplorerFolderScope {
  const pendingExplorerReveal = useAppStore((s) => s.pendingExplorerReveal)
  const activeBot = useBotForWorkspace(activeWorktreeId)
  const showsBotManagedFolders = activeBot !== null && isLocalHost && !readOnly
  const botManagedFolders = useMemo(
    () => (showsBotManagedFolders ? normalizeBotManagedFolders(activeBot.managedFolders) : []),
    [showsBotManagedFolders, activeBot]
  )
  const [selectedManagedFolder, setSelectedManagedFolder] = useBotExplorerSelectedFolder(
    showsBotManagedFolders ? activeBot.id : null,
    botManagedFolders
  )
  const browsingManagedFolder = showsBotManagedFolders && selectedManagedFolder !== null
  const effectiveWorktreePath = browsingManagedFolder ? selectedManagedFolder : baseWorktreePath

  // Editor external watch only covers bot home; watch the selected managed folder while visible.
  useEffect(() => {
    if (!browsingManagedFolder || !selectedManagedFolder || !rightSidebarOpen || !isLocalHost) {
      return
    }
    void window.api.fs.watchWorktree({ worktreePath: selectedManagedFolder }).catch(() => {})
    return () => {
      void window.api.fs.unwatchWorktree({ worktreePath: selectedManagedFolder }).catch(() => {})
    }
  }, [browsingManagedFolder, selectedManagedFolder, rightSidebarOpen, isLocalHost])

  // Switch to the matching managed folder (or back to bot home) when revealing an open file.
  useEffect(() => {
    if (
      !showsBotManagedFolders ||
      !pendingExplorerReveal ||
      pendingExplorerReveal.worktreeId !== activeWorktreeId
    ) {
      return
    }
    const targetPath = pendingExplorerReveal.filePath
    const matchingFolder = botManagedFolders.find((folder) =>
      isPathInsideOrEqual(folder, targetPath)
    )
    if (matchingFolder) {
      if (selectedManagedFolder !== matchingFolder) {
        setSelectedManagedFolder(matchingFolder)
      }
      return
    }
    if (
      baseWorktreePath &&
      isPathInsideOrEqual(baseWorktreePath, targetPath) &&
      selectedManagedFolder !== null
    ) {
      setSelectedManagedFolder(null)
    }
  }, [
    showsBotManagedFolders,
    pendingExplorerReveal,
    activeWorktreeId,
    botManagedFolders,
    selectedManagedFolder,
    setSelectedManagedFolder,
    baseWorktreePath
  ])

  const hasExpandedInRoot = (expanded: ReadonlySet<string>): boolean => {
    if (expanded.size === 0) {
      return false
    }
    if (!showsBotManagedFolders || !effectiveWorktreePath) {
      return true
    }
    for (const dir of expanded) {
      if (isPathInsideOrEqual(effectiveWorktreePath, dir)) {
        return true
      }
    }
    return false
  }

  return {
    activeBot,
    showsBotManagedFolders,
    browsingManagedFolder,
    selectedManagedFolder,
    setSelectedManagedFolder,
    effectiveWorktreePath,
    managedFolderDisplayName: selectedManagedFolder
      ? basename(selectedManagedFolder) || selectedManagedFolder
      : null,
    hasExpandedInRoot
  }
}
