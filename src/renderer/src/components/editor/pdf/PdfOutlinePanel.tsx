import { type JSX, useEffect, useRef, useState } from 'react'
import { ChevronRight, ListTree, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { PdfOutlineItem } from './pdf-outline'

export function PdfOutlinePanel({
  id,
  open,
  overlay,
  items,
  activeId,
  onClose,
  onNavigate
}: {
  id: string
  open: boolean
  overlay: boolean
  items: PdfOutlineItem[]
  activeId: string | null
  onClose: () => void
  onNavigate: (pageNumber: number) => void
}): JSX.Element {
  const t = useTranslate()
  const [toggledIds, setToggledIds] = useState<ReadonlySet<string>>(() => new Set())
  const panelRef = useRef<HTMLElement>(null)
  const label = t('auto.components.editor.PdfViewer.bookmarks', 'Bookmarks')
  const closeLabel = t('auto.components.editor.PdfViewer.closeBookmarks', 'Close bookmarks')

  useEffect(() => {
    if (open) {
      panelRef.current?.focus({ preventScroll: true })
    }
  }, [open])

  const toggleGroup = (itemId: string): void => {
    setToggledIds((current) => {
      const next = new Set(current)
      if (!next.delete(itemId)) {
        next.add(itemId)
      }
      return next
    })
  }

  const renderEntry = (item: PdfOutlineItem, depth: number): JSX.Element => {
    const title =
      item.title || t('auto.components.editor.PdfViewer.untitledBookmark', 'Untitled bookmark')
    const expanded = (depth === 0) !== toggledIds.has(item.id)
    const active = item.id === activeId
    const { pageNumber } = item

    return (
      <li key={item.id}>
        <div
          className="flex min-w-0 items-center gap-0.5 rounded-md data-[current=true]:bg-accent data-[current=true]:text-accent-foreground"
          data-current={active || undefined}
          style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}
        >
          {item.children.length > 0 ? (
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="icon-xs"
              aria-label={
                expanded
                  ? t('auto.components.editor.PdfViewer.collapseBookmark', 'Collapse {{title}}', {
                      title
                    })
                  : t('auto.components.editor.PdfViewer.expandBookmark', 'Expand {{title}}', {
                      title
                    })
              }
              aria-expanded={expanded}
              onClick={() => toggleGroup(item.id)}
            >
              <ChevronRight className={cn(expanded && 'rotate-90')} />
            </Button>
          ) : (
            <span className="w-6 shrink-0" aria-hidden="true" />
          )}
          {pageNumber === undefined ? (
            <span
              className="min-w-0 truncate px-2 py-1 text-xs text-muted-foreground"
              title={title}
            >
              {title}
            </span>
          ) : (
            <Button
              type="button"
              variant={active ? 'ghost-on-accent-inset' : 'ghost-inset'}
              size="xs"
              className="min-w-0 flex-1 justify-start"
              aria-current={active ? 'location' : undefined}
              title={title}
              onClick={() => onNavigate(pageNumber)}
            >
              <span className={cn('truncate', active ? 'font-semibold' : 'font-normal')}>
                {title}
              </span>
            </Button>
          )}
        </div>
        {item.children.length > 0 && expanded ? (
          <ul>{item.children.map((child) => renderEntry(child, depth + 1))}</ul>
        ) : null}
      </li>
    )
  }

  return (
    <nav
      ref={panelRef}
      id={id}
      aria-label={label}
      tabIndex={-1}
      className={cn(
        'w-64 max-w-full shrink-0 flex-col border-e bg-background text-foreground outline-none',
        open ? 'flex' : 'hidden',
        overlay && 'absolute inset-y-0 start-0 z-10 shadow-floating'
      )}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3 text-xs font-semibold text-muted-foreground">
        <ListTree className="size-3.5 shrink-0" />
        <span className="flex-1 truncate">{label}</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={closeLabel}
              onClick={onClose}
            >
              <X className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {closeLabel}
          </TooltipContent>
        </Tooltip>
      </div>
      <ul className="scrollbar-editor min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-2">
        {open ? items.map((item) => renderEntry(item, 0)) : null}
      </ul>
    </nav>
  )
}
