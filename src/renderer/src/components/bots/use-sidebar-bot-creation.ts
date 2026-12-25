import { useCallback, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store'
import type { Bot } from '../../../../shared/bot-types'
import { botSidebarHostShown } from '../../../../shared/bots/bot-sidebar-host-filter'
import { placeCreatedBotInFolder } from './bot-folder-create'
import { saveFolders } from './bot-folder-storage'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'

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
  const [dialog, setDialog] = useState<{ mode: 'new' | 'import'; folderId?: string } | null>(null)
  const openNewInFolder = useCallback(
    (folderId: string) => setDialog({ mode: 'new', folderId }),
    []
  )
  const folderId = dialog?.folderId

  async function onCreated(bot: Bot): Promise<void> {
    if (!folderId) {
      return
    }
    const sidebarKey = botSidebarEntryKey(bot)
    const saved = await saveFolders((layout) =>
      placeCreatedBotInFolder(layout, folderId, sidebarKey, order, !isSecondaryAppWindow())
    )
    if (!saved) {
      return
    }
    if (
      !botSidebarHostShown(bot.hostId, useAppStore.getState().botsVisibleHostIds, isSharedBotHost)
    ) {
      toast.info(
        t('bots.folders.hiddenByHost', 'The Hosts filter hides {{name}}.', {
          name: bot.name
        })
      )
      return
    }
    revealBotSidebarRow({
      sidebarKey,
      isCurrent: () => listRef.current !== null,
      focusName: false,
      getList: () => listRef.current
    })
  }

  return {
    mode: dialog?.mode,
    openNewInFolder,
    openNew: () => {
      setNewMenuOpen(false)
      setDialog({ mode: 'new' })
    },
    // NewBotDialog closes before invoking its import callback.
    openImport: () => setDialog({ mode: 'import', folderId }),
    close: () => setDialog(null),
    onCreated
  }
}
