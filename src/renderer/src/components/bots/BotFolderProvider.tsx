import {
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { FolderMenuContext, type FolderAction } from './BotFolderMenu'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { saveFolders, unfoldBotFolder } from './bot-folder-storage'
import { botFolderKey } from '../../../../shared/bots/bot-folder-tree'
import {
  indexBotFolders,
  moveToFolder,
  unfoldFolderPath,
  type FolderLayout
} from './bot-sidebar-folders'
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
  manual,
  order,
  savedEntries,
  selectionForEntry,
  listRef,
  endForReveal
}: {
  startWithFolder?: boolean
  children: ReactNode
  enabled: boolean
  manual: boolean
  layout: FolderLayout
  /** The entries a write may place, also those in other windows, so it keeps their places. */
  order: readonly string[]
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
  const menu = useMemo(() => {
    if (!enabled) {
      return null
    }
    const unfoldsHere = isSecondaryAppWindow()
    const move = (keys: readonly string[], id: string | null, from?: string) => {
      const ticket = ++revision.current
      let target = id
      void saveFolders((current) => {
        const { byId, byKey } = indexBotFolders(current.folders)
        if (from !== undefined) {
          if (keys.some((key) => byKey.get(key)?.id !== from)) {
            return current
          }
          target = byKey.get(botFolderKey(from))?.id ?? null
        }
        if (target !== null && !byId.has(target)) {
          toast.error(t('bots.folders.missing', 'The destination folder no longer exists.'))
          return current
        }
        const moved = moveToFolder(current, keys, { folder: target }, order)
        return moved !== current && target !== null && !unfoldsHere
          ? unfoldFolderPath(moved, botFolderKey(target))
          : moved
      }).then((saved) => {
        if (saved && ticket === revision.current) {
          if (unfoldsHere && target !== null) {
            unfoldBotFolder(botFolderKey(target), () => true)
          }
          finishFolderEdit(target)
        }
      })
    }
    return {
      layout,
      manualOrder: manual || unfoldsHere ? order : undefined,
      edit: (action: FolderAction) => {
        revision.current++
        setFolderAction(action)
      },
      move,
      moveUp: (keys: readonly string[], parentId: string) => move(keys, null, parentId)
    }
  }, [enabled, layout, manual, order, finishFolderEdit, t])
  return (
    <FolderMenuContext.Provider value={menu}>
      {children}
      {folderAction && (
        <Suspense fallback={null}>
          <FolderDialog
            action={folderAction}
            entries={savedEntries}
            layout={layout}
            order={order}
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
