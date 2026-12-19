import { Suspense, useCallback, useMemo, useState, type ReactNode, type RefObject } from 'react'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { FolderMenuContext, type FolderAction } from './BotFolderMenu'
import { saveFolders } from './bot-folder-storage'
import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import type { BotSidebarSelectionEntry, BotSidebarRowSelection } from './use-bot-sidebar-selection'
const FolderDialog = lazyWithPreload(
  () => import('./BotFolderDialog').then((m) => ({ default: m.BotFolderDialog })),
  { reloadKey: 'bot-folder-dialog' }
)

export function BotFolderProvider({
  children,
  enabled,
  layout,
  savedEntries,
  selectionForEntry,
  listRef,
  endForReveal
}: {
  children: ReactNode
  enabled: boolean
  layout: FolderLayout
  savedEntries: readonly BotSidebarSelectionEntry[]
  selectionForEntry: (entry: BotSidebarSelectionEntry) => BotSidebarRowSelection
  listRef: RefObject<HTMLDivElement | null>
  endForReveal: () => void
}) {
  const [folderAction, setFolderAction] = useState<FolderAction | null>(null)
  const finishFolderEdit = useCallback(
    (id: string | null) => {
      setFolderAction(null)
      endForReveal()
      if (savedEntries[0]) {
        selectionForEntry(savedEntries[0]).onClearSelection()
      }
      if (id) {
        requestAnimationFrame(() => {
          const list = listRef.current
          if (!list) {
            return
          }
          const header = Array.from(list.querySelectorAll<HTMLElement>('[data-bot-folder]')).find(
            (el) => el.dataset.botFolder === id
          )
          if (header) {
            revealElementInScrollContainer(list, header, 'instant')
          } else {
            botSidebarVirtualScrollers.get(list)?.(`folder:${id}`)
          }
        })
      }
    },
    [endForReveal, listRef, selectionForEntry, savedEntries]
  )
  const menu = useMemo(
    () =>
      enabled
        ? {
            layout,
            edit: setFolderAction,
            move: (keys: readonly string[], id: string | null) => {
              void saveFolders((l) => moveToFolder(l, keys, { folder: id })).then((saved) => {
                if (saved) {
                  finishFolderEdit(id)
                }
              })
            }
          }
        : null,
    [enabled, layout, finishFolderEdit]
  )
  return (
    <FolderMenuContext.Provider value={menu}>
      {children}
      {folderAction && (
        <Suspense fallback={null}>
          <FolderDialog
            action={folderAction}
            entries={savedEntries}
            layout={layout}
            onClose={() => setFolderAction(null)}
            onSaved={finishFolderEdit}
          />
        </Suspense>
      )}
    </FolderMenuContext.Provider>
  )
}
