import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp, GripVertical, Plus, SlidersHorizontal, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { hasPointerBeenReleased } from '@/components/sidebar/worktree-list/drag/header-drag-pointer-release'
import { useHeaderDragBodyCursor } from '@/components/sidebar/worktree-list/drag/header-drag-body-cursor'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import type { BotSidebarTab } from '../../../../shared/bots/bot-sidebar-tabs'
import type { BotSidebarTabMeta } from './use-bot-sidebar-tab-signals'

const VERTICAL_DRAG_THRESHOLD_PX = 4

function measureVerticalRowDrop(
  list: HTMLElement,
  clientY: number,
  fromIndex: number
): { toIndex: number | null; indicatorY: number | null } | null {
  const rows = [...list.querySelectorAll<HTMLElement>('[data-manage-tab-row-id]')]
  if (rows.length <= 1) {
    return null
  }
  const listRect = list.getBoundingClientRect()
  const rects = rows.map((row) => row.getBoundingClientRect())

  let slotIndex = rects.length
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index]!
    if (clientY < rect.top + rect.height / 2) {
      slotIndex = index
      break
    }
  }
  if (slotIndex === fromIndex || slotIndex === fromIndex + 1) {
    return { toIndex: null, indicatorY: null }
  }
  const toIndex = slotIndex < fromIndex ? slotIndex : slotIndex - 1
  const rawY =
    slotIndex === 0
      ? rects[0]!.top - listRect.top + list.scrollTop
      : slotIndex === rects.length
        ? rects.at(-1)!.bottom - listRect.top + list.scrollTop
        : (rects[slotIndex - 1]!.bottom + rects[slotIndex]!.top) / 2 - listRect.top + list.scrollTop
  return { toIndex, indicatorY: Math.round(rawY) }
}

/** Vertical list dialog for easily reordering, editing, creating, and deleting bot sidebar tabs. */
export function BotSidebarManageTabsDialog({
  tabs,
  metaByTabId,
  canCreateTab,
  onReorderTab,
  onEditTab,
  onDeleteTab,
  onCreateTab,
  onClose
}: {
  tabs: readonly BotSidebarTab[]
  metaByTabId: ReadonlyMap<string, BotSidebarTabMeta>
  canCreateTab: boolean
  onReorderTab: (tabId: string, toIndex: number) => void
  onEditTab: (tab: BotSidebarTab) => void
  onDeleteTab: (tab: BotSidebarTab) => void
  onCreateTab: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLDivElement>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropIndicatorY, setDropIndicatorY] = useState<number | null>(null)
  const cancelDragRef = useRef<(() => void) | null>(null)
  const onReorderRef = useRef(onReorderTab)
  useLayoutEffect(() => {
    onReorderRef.current = onReorderTab
  })

  useHeaderDragBodyCursor(draggingId !== null)
  useEffect(() => () => cancelDragRef.current?.(), [])

  const startRowDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>, tabId: string, fromIndex: number) => {
      if (event.button !== 0) {
        return
      }
      const target = event.target
      if (target instanceof Element && target.closest('button')) {
        return
      }
      cancelDragRef.current?.()
      const startY = event.clientY
      const pointerId = event.pointerId
      const sourceRow = event.currentTarget
      let promoted = false
      let latestToIndex: number | null = null
      let preview: ReturnType<typeof createSidebarDragPreview> | null = null

      const stop = (): void => {
        preview?.preview.remove()
        preview = null
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('blur', onBlur)
        if (cancelDragRef.current === cancel) {
          cancelDragRef.current = null
        }
      }

      const finish = (commit: boolean): void => {
        stop()
        if (commit && promoted && latestToIndex !== null && latestToIndex !== fromIndex) {
          onReorderRef.current(tabId, latestToIndex)
        }
        setDraggingId(null)
        setDropIndicatorY(null)
      }

      const cancel = (): void => finish(false)
      cancelDragRef.current = cancel

      const onMove = (move: PointerEvent): void => {
        if (move.pointerId !== pointerId) {
          return
        }
        if (hasPointerBeenReleased(move)) {
          finish(false)
          return
        }
        if (!promoted) {
          if (Math.abs(move.clientY - startY) < VERTICAL_DRAG_THRESHOLD_PX) {
            return
          }
          promoted = true
          preview = createSidebarDragPreview({
            sourceRow,
            pointerX: move.clientX,
            pointerY: move.clientY,
            draggedCount: 1
          })
          setDraggingId(tabId)
        }
        if (preview) {
          updateSidebarDragPreviewPosition({
            ...preview,
            pointerX: move.clientX,
            pointerY: move.clientY
          })
        }
        const list = listRef.current
        if (list) {
          const drop = measureVerticalRowDrop(list, move.clientY, fromIndex)
          latestToIndex = drop?.toIndex ?? null
          setDropIndicatorY(drop?.indicatorY ?? null)
        }
      }

      const onUp = (up: PointerEvent): void => {
        if (up.pointerId === pointerId) {
          finish(true)
        }
      }
      const onCancel = (cancelEvent: PointerEvent): void => {
        if (cancelEvent.pointerId === pointerId) {
          finish(false)
        }
      }
      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === 'Escape') {
          finish(false)
        }
      }
      const onBlur = (): void => finish(false)

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('blur', onBlur)
    },
    []
  )

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent scrollable density="compact" className="sm:max-w-md">
        <DialogHeader className="shrink-0 text-left">
          <DialogTitle size="compact" className="mr-6">
            {t('bots.tabs.manageTitle', 'Manage tabs')}
          </DialogTitle>
          <DialogDescription>
            {t(
              'bots.tabs.manageDescription',
              'Drag rows or use arrows to reorder tabs in the Bots sidebar.'
            )}
          </DialogDescription>
        </DialogHeader>

        <div
          ref={listRef}
          role="list"
          className="scrollbar-sleek relative flex max-h-72 min-h-0 flex-col gap-1 overflow-y-auto rounded-md border border-border p-1"
        >
          {tabs.length === 0 ? (
            <p className="px-2 py-4 text-center text-xs text-muted-foreground">
              {t('bots.tabs.manageEmpty', 'No custom tabs yet.')}
            </p>
          ) : (
            tabs.map((tab, index) => {
              const count = metaByTabId.get(tab.id)?.count ?? 0
              const moveUpLabel = t('bots.tabs.moveUp', 'Move up')
              const moveDownLabel = t('bots.tabs.moveDown', 'Move down')
              const editLabel = t('bots.tabs.editMembers', 'Edit tab…')
              const deleteLabel = t('bots.tabs.delete', 'Delete tab')

              return (
                <div
                  key={tab.id}
                  role="listitem"
                  data-manage-tab-row-id={tab.id}
                  className={cn(
                    'flex h-9 shrink-0 cursor-grab items-center gap-2 rounded-md px-2 transition-colors hover:bg-accent active:cursor-grabbing',
                    draggingId === tab.id && 'opacity-35'
                  )}
                  onPointerDown={(event) => startRowDrag(event, tab.id, index)}
                >
                  <GripVertical aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                    {tab.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {count}
                  </span>
                  <div className="flex shrink-0 items-center">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-xs"
                          disabled={index === 0}
                          aria-label={moveUpLabel}
                          onClick={() => onReorderTab(tab.id, index - 1)}
                        >
                          <ChevronUp className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {moveUpLabel}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-xs"
                          disabled={index === tabs.length - 1}
                          aria-label={moveDownLabel}
                          onClick={() => onReorderTab(tab.id, index + 1)}
                        >
                          <ChevronDown className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {moveDownLabel}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-xs"
                          aria-label={editLabel}
                          onClick={() => onEditTab(tab)}
                        >
                          <SlidersHorizontal className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {editLabel}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost-muted-destructive"
                          size="icon-xs"
                          aria-label={deleteLabel}
                          onClick={() => onDeleteTab(tab)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent side="top" sideOffset={4}>
                        {deleteLabel}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              )
            })
          )}

          {dropIndicatorY !== null ? (
            <div
              role="presentation"
              aria-hidden
              className="pointer-events-none absolute right-2 left-2 z-20 flex h-2 -translate-y-1/2 items-center"
              style={{ top: `${dropIndicatorY}px` }}
            >
              <span className="size-1.5 shrink-0 rounded-full bg-ring" />
              <span className="h-0.5 flex-1 rounded-full bg-ring" />
              <span className="size-1.5 shrink-0 rounded-full bg-ring" />
            </div>
          ) : null}
        </div>

        <DialogFooter className="shrink-0 flex-row flex-wrap items-center justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mr-auto"
            disabled={!canCreateTab}
            onClick={onCreateTab}
          >
            <Plus className="size-3.5" />
            {t('bots.tabs.newTab', 'New tab')}
          </Button>
          <Button type="button" size="sm" autoFocus onClick={onClose}>
            {t('bots.tabs.done', 'Done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
