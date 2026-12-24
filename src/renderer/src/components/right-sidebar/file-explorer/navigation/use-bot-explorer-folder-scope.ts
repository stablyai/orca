import { useCallback, useEffect, useMemo } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useBotForWorkspace } from '@/components/bots/bot-workspace'
import {
  acquireSharedLocalWatchRoot,
  releaseSharedLocalWatchRoot
} from '@/components/editor/external-changes/watching/editor-external-watch-local-roots'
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
  folderDisplayTitle: string
  hasExpandedInRoot: (expanded: ReadonlySet<string>) => boolean
}

/** Prefers the currently selected managed folder when nested attachments both contain the revealed path. */
export function resolveBotManagedFolderForReveal(
  selectedManagedFolder: string | null,
  botManagedFolders: readonly string[],
  filePath: string
): string | null {
  if (selectedManagedFolder && isPathInsideOrEqual(selectedManagedFolder, filePath)) {
    return selectedManagedFolder
  }
  return botManagedFolders.find((folder) => isPathInsideOrEqual(folder, filePath)) ?? null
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
  const t = useTranslate()
  const pendingExplorerReveal = useAppStoreKey('pendingExplorerReveal')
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
  // Resolve reveal destination synchronously so useFileExplorerReveal receives the matching root in the same commit.
  const pendingRevealForBot =
    showsBotManagedFolders &&
    pendingExplorerReveal &&
    pendingExplorerReveal.worktreeId === activeWorktreeId
      ? pendingExplorerReveal
      : null
  const revealMatchedFolder = pendingRevealForBot
    ? resolveBotManagedFolderForReveal(
        selectedManagedFolder,
        botManagedFolders,
        pendingRevealForBot.filePath
      )
    : null
  const revealTargetsBotHome = Boolean(
    pendingRevealForBot &&
    baseWorktreePath &&
    isPathInsideOrEqual(baseWorktreePath, pendingRevealForBot.filePath)
  )
  const activeSelectedFolder =
    revealMatchedFolder !== null
      ? revealMatchedFolder
      : revealTargetsBotHome
        ? null
        : selectedManagedFolder
  const browsingManagedFolder = showsBotManagedFolders && activeSelectedFolder !== null
  const effectiveWorktreePath = browsingManagedFolder ? activeSelectedFolder : baseWorktreePath

  // Share reference-counted local watches with useEditorExternalWatch so switching folders never tears down an editor watch.
  useEffect(() => {
    if (!browsingManagedFolder || !activeSelectedFolder || !rightSidebarOpen || !isLocalHost) {
      return
    }
    void acquireSharedLocalWatchRoot(activeSelectedFolder)
    return () => {
      releaseSharedLocalWatchRoot(activeSelectedFolder)
    }
  }, [browsingManagedFolder, activeSelectedFolder, rightSidebarOpen, isLocalHost])

  // Persist the reveal-driven folder switch once the reveal finishes clearing pendingExplorerReveal.
  useEffect(() => {
    if (revealMatchedFolder !== null) {
      if (selectedManagedFolder !== revealMatchedFolder) {
        setSelectedManagedFolder(revealMatchedFolder)
      }
      return
    }
    if (revealTargetsBotHome && selectedManagedFolder !== null) {
      setSelectedManagedFolder(null)
    }
  }, [revealMatchedFolder, revealTargetsBotHome, selectedManagedFolder, setSelectedManagedFolder])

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

  const handleSelectManagedFolder = useCallback(
    (folderPath: string | null) => {
      if (pendingRevealForBot) {
        appStoreActions.clearPendingExplorerReveal(pendingRevealForBot)
      }
      setSelectedManagedFolder(folderPath)
    },
    [pendingRevealForBot, setSelectedManagedFolder]
  )

  return {
    activeBot,
    showsBotManagedFolders,
    browsingManagedFolder,
    selectedManagedFolder: activeSelectedFolder,
    setSelectedManagedFolder: handleSelectManagedFolder,
    effectiveWorktreePath,
    folderDisplayTitle: activeSelectedFolder
      ? basename(activeSelectedFolder) || activeSelectedFolder
      : t('bots.files.botFilesTitle', 'Bot files'),
    hasExpandedInRoot
  }
}
