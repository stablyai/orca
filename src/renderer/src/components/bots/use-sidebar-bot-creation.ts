import { useCallback, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { Bot } from '../../../../shared/bot-types'
import { placeCreatedBotInFolder } from './bot-folder-create'
import { saveFolders } from './bot-folder-storage'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

export function useSidebarBotCreation({
  foldersEnabled,
  savedEntries,
  listRef,
  setNewMenuOpen
}: {
  foldersEnabled: boolean
  savedEntries: readonly BotSidebarSelectionEntry[]
  listRef: RefObject<HTMLDivElement | null>
  setNewMenuOpen: Dispatch<SetStateAction<boolean>>
}) {
  const [state, setState] = useState<{
    mode: 'new' | 'import'
    folderId: string | null
  } | null>(null)
  const openNew = useCallback((): void => {
    setNewMenuOpen(false)
    setState({ mode: 'new', folderId: null })
  }, [setNewMenuOpen])
  const openNewInFolder = useCallback((folderId: string): void => {
    setState({ mode: 'new', folderId })
  }, [])
  const openImport = useCallback((): void => {
    setState((current) => ({ mode: 'import', folderId: current?.folderId ?? null }))
  }, [])
  const close = useCallback((): void => setState(null), [])
  const folderId = foldersEnabled ? (state?.folderId ?? null) : null
  const onBotCreated = folderId
    ? (bot: Bot): void => {
        const entryKey = botSidebarEntryKey(bot)
        const looseOrder = savedEntries.map((entry) => entry.id)
        void saveFolders((l) => placeCreatedBotInFolder(l, folderId, entryKey, looseOrder)).then(
          (saved) => {
            if (saved) {
              revealBotSidebarRow({
                sidebarKey: entryKey,
                isCurrent: () => true,
                focusName: false,
                getList: () => listRef.current
              })
            }
          }
        )
      }
    : undefined
  return { mode: state?.mode ?? null, openNew, openNewInFolder, openImport, close, onBotCreated }
}
