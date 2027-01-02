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
import { useIsolatedStatusAnnouncement } from '@/hooks/use-status-announcement'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { saveFolders } from './bot-folder-storage'
import {
  isBotPin,
  moveBotPin,
  setSidebarBotHidden,
  toggleBotPin
} from '../sidebar/ordering/bot-pins'
import { moveToFolder } from './bot-sidebar-folders'
import { botSidebarVirtualScrollers } from '../sidebar/rows/bot-sidebar-virtual-scroll'
import type { useBotSidebarList } from '../sidebar/use-bot-sidebar-list'
import type {
  BotSidebarSelectionEntry,
  BotSidebarRowSelection
} from '../sidebar/ordering/use-bot-sidebar-selection'
import { focusFellToNothing } from '../needs-you/use-needs-you-focus'
const FolderDialog = lazyWithPreload(
  () => import('./BotFolderDialog').then((m) => ({ default: m.BotFolderDialog })),
  { reloadKey: 'bot-folder-dialog' }
)

/** Once a menu has closed, puts lost focus back on the row, else beside it. Never takes newer focus. */
function keepRowFocus(list: HTMLElement | null, ids: readonly (string | undefined)[]): void {
  const until = performance.now() + 500
  const step = (): void => {
    if (document.querySelector('[role="menu"]') && performance.now() < until) {
      requestAnimationFrame(step)
    } else if (focusFellToNothing()) {
      const places = ids.map((id) => `[data-bot-row="${CSS.escape(id ?? '')}"]`)
      const place = [...places, '[data-bot-pins-header]', '[data-hidden-bots]'].find((each) =>
        list?.querySelector(each)
      )
      const stop = ':is([data-worktree-title-inline-rename],button,[tabindex="0"])'
      if (place) {
        list?.querySelector<HTMLElement>(`${place} ${stop}`)?.focus({ preventScroll: true })
      }
      // A restored bot may be outside the virtual window.
      if (focusFellToNothing()) {
        list
          ?.closest('[data-bot-sidebar-section]')
          ?.querySelector<HTMLElement>(
            '[data-sidebar-section-fold="bots"], [data-bot-sidebar-search-toggle]'
          )
          ?.focus({ preventScroll: true })
      }
    }
  }
  requestAnimationFrame(step)
}

export function BotFolderProvider({
  startWithFolder,
  children,
  enabled,
  list: { sharedLayout: layout, layout: shown, manual, grouped, rows, pinned, canPin, hiddenBots },
  order,
  savedEntries,
  selectionForEntry,
  listRef,
  endForReveal,
  onNewBotInFolder
}: {
  startWithFolder?: boolean
  children: ReactNode
  enabled: boolean
  list: ReturnType<typeof useBotSidebarList>
  /** The entries a write may place, also those in other windows, so it keeps their places. */
  order: readonly string[]
  savedEntries: readonly BotSidebarSelectionEntry[]
  selectionForEntry: (entry: BotSidebarSelectionEntry) => BotSidebarRowSelection
  listRef: RefObject<HTMLDivElement | null>
  onNewBotInFolder?: (folderId: string) => void
  endForReveal: () => void
}) {
  const t = useTranslate()
  const shownFolders = shown.folders
  const manualRootIds = manual ? grouped?.rootIds : undefined
  const { announce, statusRegion } = useIsolatedStatusAnnouncement()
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
  const pins = useMemo(() => {
    if (!canPin) {
      return null
    }
    const listed = pinned?.listed ?? []
    const nameOf = (id: string): string => {
      const entry = savedEntries.find((each) => each.id === id)
      const owner = entry?.kind === 'bot' ? entry.bot : entry?.group
      return (owner ?? layout.folders.find((folder) => `folder:${folder.id}` === id))?.name ?? ''
    }
    return {
      hidden: hiddenBots,
      setHidden: (id: string, hide: boolean) => {
        if (!setSidebarBotHidden(id, hide)) {
          return
        }
        if (hide) {
          toast(
            t('bots.visibility.hidden', '{{name}} hidden from the sidebar', { name: nameOf(id) }),
            {
              action: {
                label: t('common.undo', 'Undo'),
                onClick: () => setSidebarBotHidden(id, false)
              }
            }
          )
          const at = rows.findIndex((row) => row.id === id)
          if (at !== -1) {
            keepRowFocus(listRef.current, [(rows[at + 1] ?? rows[at - 1])?.id])
          }
        } else {
          const folder = grouped?.byKey.get(id)
          keepRowFocus(listRef.current, [id, folder && `folder:${folder.id}`])
        }
      },
      listed,
      own: pinned?.own,
      filedIn: (id: string) => grouped?.byKey.get(id)?.id,
      toggle: (id: string) => {
        const at = rows.findIndex((row) => row.id === id)
        const unpins = isBotPin(id)
        if (toggleBotPin(id, !listed.length) && unpins) {
          announce(t('bots.pins.removed', '{{name}} unpinned', { name: nameOf(id) }))
        }
        keepRowFocus(listRef.current, [id, (rows[at + 1] ?? rows[at - 1])?.id])
      },
      shift: (id: string, step: number) => {
        const to = listed.indexOf(id) + step
        if (listed[to] && moveBotPin(listed, id, to)) {
          const at = { name: nameOf(id), at: to + 1, count: listed.length }
          announce(t('bots.pins.position', '{{name}}, {{at}} of {{count}}', at))
          keepRowFocus(listRef.current, [id])
        }
      }
    }
  }, [announce, canPin, pinned, grouped, rows, savedEntries, layout, listRef, t, hiddenBots])
  const menu = useMemo(
    () =>
      enabled
        ? {
            layout,
            pins,
            newBot: onNewBotInFolder,
            rootIds: manualRootIds ?? shownFolders.map((f) => `folder:${f.id}`),
            manualOrder: manualRootIds || isSecondaryAppWindow() ? order : undefined,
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
                return moveToFolder(l, keys, { folder: id }, order)
              }).then((saved) => {
                if (saved && ticket === revision.current) {
                  finishFolderEdit(id)
                }
              })
            }
          }
        : null,
    [
      enabled,
      layout,
      pins,
      shownFolders,
      manualRootIds,
      order,
      finishFolderEdit,
      onNewBotInFolder,
      t
    ]
  )
  return (
    <FolderMenuContext.Provider value={menu}>
      {children}
      {statusRegion}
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
