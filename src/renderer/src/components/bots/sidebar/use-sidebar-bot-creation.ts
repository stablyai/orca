import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { botsExpect } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Bot } from '#shared/bot-types'
import { botSidebarHostShown } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import { placeCreatedBotInFolder } from '../folders/bot-folder-create'
import { subscribeBotFolders } from '../folders/bot-folder-preference'
import { readFolderLayout } from '../folders/bot-sidebar-folders'
import { saveFolders } from '../folders/bot-folder-storage'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import { openBotTemplates } from '../templates/bot-templates-open'
import { readEffectiveBotsVisibleHostIds } from './hosts/bot-sidebar-host-state'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'

// “No folder” leaves no key at the top level until manual ordering starts.
function watchPreviousPlacements(remember: (key: string) => void): () => void {
  return subscribeBotFolders((previous) => {
    if (!previous) {
      return
    }
    try {
      const layout = readFolderLayout(previous)
      layout.folders.forEach((folder) => folder.keys.forEach(remember))
      layout.loose.forEach(remember)
    } catch {
      // A recovered layout may have replaced invalid storage.
    }
  })
}

/** Whether a newly created bot's host is visible under the effective Bots host filter. */
export function isCreatedBotHostVisible(bot: BotRef): boolean {
  const visibleHostIds = readEffectiveBotsVisibleHostIds({
    state: useAppStore.getState(),
    statuses: readRuntimeStatuses(),
    isShared: isSharedBotHost
  })
  return botSidebarHostShown(bot.hostId, visibleHostIds, isSharedBotHost)
}

async function savePlacement(
  folderId: string,
  bot: BotRef,
  order: readonly string[],
  listRef: RefObject<HTMLDivElement | null>
): Promise<void> {
  const sidebarKey = botSidebarEntryKey(bot)
  let moved = false
  const stop = watchPreviousPlacements((key) => {
    if (key === sidebarKey) {
      moved = true
    }
  })
  const saved = await saveFolders(
    (layout) => {
      if (moved || !botsExpect(bot.hostId, (entry) => entry.id === bot.id)) {
        return layout
      }
      return placeCreatedBotInFolder(layout, folderId, sidebarKey, order, !isSecondaryAppWindow())
    },
    { offerRetry: true }
  ).finally(stop)
  if (saved) {
    revealBotSidebarRow({
      sidebarKey,
      isCurrent: () => listRef.current !== null && isCreatedBotHostVisible(bot),
      focusName: false,
      getList: () => listRef.current
    })
  }
}

export function useSidebarBotCreation({
  order,
  listRef,
  setNewMenuOpen
}: {
  order: readonly string[]
  listRef: RefObject<HTMLDivElement | null>
  setNewMenuOpen: (open: boolean) => void
}) {
  const t = useTranslate()
  const [dialog, setDialog] = useState<{
    mode: 'new' | 'import' | 'templates'
    folderId?: string
  } | null>(null)
  const openNewInFolder = useCallback(
    (folderId: string) => setDialog({ mode: 'new', folderId }),
    []
  )
  const folderId = dialog?.folderId

  const previous = useRef(new Set<string>())
  useEffect(() => {
    const keys = previous.current
    keys.clear()
    return folderId ? watchPreviousPlacements((key) => keys.add(key)) : undefined
  }, [folderId])

  async function onCreated(bot: Bot): Promise<void> {
    if (!folderId) {
      return
    }
    if (!isCreatedBotHostVisible(bot)) {
      toast.info(
        t('bots.folders.hiddenByHost', 'The Hosts filter hides {{name}}.', {
          name: bot.name
        })
      )
    }
    if (!previous.current.has(botSidebarEntryKey(bot))) {
      await savePlacement(folderId, bot, order, listRef)
    }
  }

  const openTemplates = (): void => {
    setDialog({ mode: 'templates', folderId })
    openBotTemplates(undefined, onCreated)
  }

  return {
    // Bot templates opens over the app, not in this sidebar.
    dialog:
      dialog && dialog.mode !== 'templates'
        ? {
            mode: dialog.mode,
            onClose: () => setDialog(null),
            onCreated,
            // NewBotDialog closes before invoking its import and templates callbacks.
            onImport: () => setDialog({ mode: 'import', folderId }),
            onTemplates: openTemplates
          }
        : null,
    openNewInFolder,
    openNew: () => {
      setNewMenuOpen(false)
      setDialog({ mode: 'new' })
    },
    openImport: () => setDialog({ mode: 'import' })
  }
}
