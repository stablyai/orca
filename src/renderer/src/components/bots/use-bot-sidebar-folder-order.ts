import { useCallback, useRef } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { reorderBotSidebarFolders } from '../../../../shared/bots/bot-sidebar-folders'
import { botSidebarFolderRowId } from '../../../../shared/bots/bot-sidebar-folder-rows'
import { botErrorMessage } from './bot-presentation'

export function useBotSidebarFolderOrder() {
  const setBotSidebarFolders = useAppStore((state) => state.setBotSidebarFolders)
  const pendingOrder = useRef<Map<string, number> | null>(null)
  return useCallback(
    (rowId: string, tabOrder: number) => {
      if (pendingOrder.current) {
        pendingOrder.current.set(rowId, tabOrder)
        return
      }
      const order = new Map([[rowId, tabOrder]])
      pendingOrder.current = order
      queueMicrotask(() => {
        pendingOrder.current = null
        void setBotSidebarFolders((current) => {
          let folders = current.folders
          const parents = new Set(
            folders
              .filter((folder) => order.has(botSidebarFolderRowId(folder.id)))
              .map((folder) => folder.parentId)
          )
          for (const parentId of parents) {
            const siblings = folders.filter((folder) => folder.parentId === parentId)
            const orderedIds = siblings
              .map((folder, index) => ({
                id: folder.id,
                order: order.get(botSidebarFolderRowId(folder.id)) ?? index
              }))
              .sort((left, right) => left.order - right.order)
              .map(({ id }) => id)
            folders = reorderBotSidebarFolders(folders, parentId, orderedIds)
          }
          return folders === current.folders ? current : { ...current, folders }
        }).catch((error: unknown) => toast.error(botErrorMessage(error)))
      })
    },
    [setBotSidebarFolders]
  )
}
