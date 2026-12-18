import { useMemo } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import {
  EMPTY_BOT_SIDEBAR_FOLDERS,
  layoutBotSidebarRows,
  type BotSidebarFolderListRow
} from '../../../../shared/bots/bot-sidebar-folders'

/** The Bots list with folder headers. A popped-out window stays the flat list. */
export function useBotSidebarFolderListing<E extends { id: string }>(
  entries: readonly E[],
  disabled: boolean
): {
  rows: BotSidebarFolderListRow<E>[]
  entries: E[]
  dragIndexById: ReadonlyMap<string, number>
} {
  const folders = useAppStoreKeyWhen(
    !disabled,
    'botSidebarFolders',
    (value) => value,
    EMPTY_BOT_SIDEBAR_FOLDERS
  )
  return useMemo(() => {
    const rows = layoutBotSidebarRows(entries, folders ?? EMPTY_BOT_SIDEBAR_FOLDERS)
    const listed = rows.flatMap((row) => (row.kind === 'entry' ? [row.entry] : []))
    return {
      rows,
      entries: listed,
      dragIndexById: new Map(listed.map((entry, index) => [entry.id, index]))
    }
  }, [entries, folders])
}
