import {
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject
} from 'react'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { FolderMenuContext, type FolderAction } from './BotFolderMenu'
import { BotMachineMenuContext } from './BotMachineMenu'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { saveFolders } from './bot-folder-storage'
import { moveToFolder, type FolderLayout } from './bot-sidebar-folders'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import type { BotSidebarSelectionEntry, BotSidebarRowSelection } from './use-bot-sidebar-selection'
const FolderDialog = lazyWithPreload(
  () => import('./BotFolderDialog').then((m) => ({ default: m.BotFolderDialog })),
  { reloadKey: 'bot-folder-dialog' }
)

export function BotFolderProvider({
  startWithFolder,
  children,
  enabled,
  layout,
  manualRootIds,
  savedEntries,
  selectionForEntry,
  listRef,
  endForReveal,
  machines = null
}: {
  machines?: ComponentProps<typeof BotMachineMenuContext.Provider>['value']
  startWithFolder?: boolean
  children: ReactNode
  enabled: boolean
  manualRootIds?: readonly string[]
  layout: FolderLayout
  savedEntries: readonly BotSidebarSelectionEntry[]
  selectionForEntry: (entry: BotSidebarSelectionEntry) => BotSidebarRowSelection
  listRef: RefObject<HTMLDivElement | null>
  endForReveal: () => void
}) {
  const t = useTranslate()
  const [folderAction, setFolderAction] = useState<FolderAction | null>(
    startWithFolder ? { kind: 'new', keys: [] } : null
  )
  const revision = useRef(0)
  const reveal = useRef<((id: string | null) => void) | null>(null)
  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    let frame: number | undefined
    reveal.current = (id) => {
      if (frame !== undefined) {
        cancelAnimationFrame(frame)
      }
      if (!id) {
        return
      }
      frame = requestAnimationFrame(() => {
        frame = undefined
        const list = listRef.current
        if (!list) {
          return
        }
        const header = list.querySelector<HTMLElement>(`[data-bot-folder="${CSS.escape(id)}"]`)
        if (header) {
          revealElementInScrollContainer(list, header, 'instant')
        } else {
          botSidebarVirtualScrollers.get(list)?.(`folder:${id}`)
        }
      })
    }
    return () => {
      reveal.current?.(null)
      reveal.current = null
    }
  }, [enabled, listRef])

  const finishFolderEdit = useCallback(
    (id: string | null) => {
      endForReveal()
      if (savedEntries[0]) {
        selectionForEntry(savedEntries[0]).onClearSelection()
      }
      reveal.current?.(id)
    },
    [endForReveal, selectionForEntry, savedEntries]
  )
  const menu = useMemo(
    () =>
      enabled
        ? {
            layout,
            rootIds: manualRootIds ?? layout.folders.map((f) => `folder:${f.id}`),
            manualOrder: manualRootIds ? savedEntries.map((entry) => entry.id) : undefined,
            edit: (action: FolderAction) => {
              revision.current++
              setFolderAction(action)
            },
            move: (keys: readonly string[], id: string | null) => {
              const ticket = ++revision.current
              void saveFolders((l) => {
                if (id !== null && !l.folders.some((folder) => folder.id === id)) {
                  toast.error(t('bots.folders.missing', 'The destination folder no longer exists.'))
                  return l
                }
                return moveToFolder(
                  l,
                  keys,
                  { folder: id },
                  savedEntries.map((entry) => entry.id)
                )
              }).then((saved) => {
                if (saved && ticket === revision.current) {
                  finishFolderEdit(id)
                }
              })
            }
          }
        : null,
    [enabled, layout, manualRootIds, savedEntries, finishFolderEdit, t]
  )
  return (
    <FolderMenuContext.Provider value={menu}>
      <BotMachineMenuContext.Provider value={machines}>{children}</BotMachineMenuContext.Provider>
      {folderAction && (
        <Suspense fallback={null}>
          <FolderDialog
            action={folderAction}
            entries={savedEntries}
            layout={layout}
            onClose={() => setFolderAction(null)}
            onSaved={(id) => {
              setFolderAction(null)
              finishFolderEdit(id)
            }}
          />
        </Suspense>
      )}
    </FolderMenuContext.Provider>
  )
}
