import { MarkdownTocRow } from './MarkdownTableOfContentsRow'
import '@/assets/markdown-toc.css'
import { VirtualMarkdownTableOfContents } from './VirtualMarkdownTableOfContents'
import React, { useEffect, useState } from 'react'
import { ListTree, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { animateListFold } from '@/components/ui/list-fold-transition'
import type { MarkdownTocItem, MarkdownTocLevel } from './markdown-table-of-contents'
import {
  collapseMarkdownTocToLevel,
  pruneMarkdownTocCollapsedIds,
  toggleMarkdownTocCollapsedId
} from './markdown-toc-collapse-state'
import { useTranslate } from '@/i18n/use-translate'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import {
  markdownTocCollapsedIdsCache,
  setWithLRU
} from '../../model-lifetime/retention/editor-view-state-cache'
import { useAppStore } from '@/store/index'
import { MARKDOWN_TOC_RESIZE_HANDLE_CLASS_NAME } from './markdown-toc-resize-handle'
import {
  MARKDOWN_TOC_PANEL_MIN_WIDTH,
  clampMarkdownTocPanelWidth,
  computeMaxMarkdownTocPanelWidth
} from '../../../../../../shared/editor/markdown/markdown-toc-panel-width'
import { appStoreActions } from '@/store/actions'

type MarkdownTableOfContentsPanelProps = {
  stateKey: string
  itemsReady?: boolean
  virtualized?: boolean
  items: MarkdownTocItem[]
  onClose: () => void
  onNavigate: (id: string) => void
}

const TOC_LEVELS: MarkdownTocLevel[] = [1, 2, 3, 4, 5]
const TOC_EXPAND_ALL_LEVEL: MarkdownTocLevel = 5

export function MarkdownTableOfContentsPanel({
  stateKey,
  itemsReady = true,
  virtualized = false,
  items,
  onClose,
  onNavigate
}: MarkdownTableOfContentsPanelProps): React.JSX.Element {
  const t = useTranslate()
  // Nested headings always hang off a root, so checking the roots is enough.
  const reserveDisclosureSlot = items.some((item) => item.children.length > 0)
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(
    () => markdownTocCollapsedIdsCache.get(stateKey) ?? new Set()
  )
  const markdownTocPanelWidth = useAppStore((s) => s.markdownTocPanelWidth)
  const setMarkdownTocPanelWidth = appStoreActions.setMarkdownTocPanelWidth
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null)
  const maxPanelWidth = computeMaxMarkdownTocPanelWidth(layoutWidth ?? 0)
  const renderedPanelWidth = clampMarkdownTocPanelWidth(
    markdownTocPanelWidth,
    layoutWidth ?? undefined
  )
  const { containerRef, onResizeStart } = useSidebarResize<HTMLElement>({
    isOpen: true,
    width: renderedPanelWidth,
    minWidth: MARKDOWN_TOC_PANEL_MIN_WIDTH,
    maxWidth: maxPanelWidth,
    deltaSign: 1,
    setWidth: setMarkdownTocPanelWidth
  })

  // Prune on change, not in a derivation, so a heading that is retyped does not resurrect its collapse.
  const [prevItems, setPrevItems] = useState<MarkdownTocItem[] | null>(null)
  if (itemsReady && prevItems !== items) {
    setPrevItems(items)
    setCollapsedIds((current) => pruneMarkdownTocCollapsedIds(current, items))
  }

  useEffect(() => {
    const container = containerRef.current
    const layout =
      container?.closest('[data-slot="horizontal-collapse"]')?.parentElement ??
      container?.parentElement
    if (!layout) {
      return
    }

    const updateMaxWidth = (): void => {
      setLayoutWidth(layout.clientWidth)
    }

    updateMaxWidth()
    const observer = new ResizeObserver(updateMaxWidth)
    observer.observe(layout)
    return () => observer.disconnect()
  }, [containerRef])

  useEffect(() => {
    if (itemsReady) {
      setWithLRU(markdownTocCollapsedIdsCache, stateKey, collapsedIds)
    }
  }, [stateKey, collapsedIds, itemsReady])

  const collapseToLevel = (level: MarkdownTocLevel): void => {
    const apply = (): void => {
      setCollapsedIds(collapseMarkdownTocToLevel(items, level))
    }
    if (virtualized) {
      animateListFold(
        containerRef.current?.querySelector<HTMLElement>('[data-list-fold-viewport]'),
        apply
      )
      return
    }
    apply()
  }

  const toggleCollapsed = (id: string): void => {
    const apply = (): void => {
      setCollapsedIds((current) => toggleMarkdownTocCollapsedId(current, id))
    }
    if (virtualized) {
      animateListFold(
        containerRef.current?.querySelector<HTMLElement>('[data-list-fold-viewport]'),
        apply
      )
      return
    }
    apply()
  }

  return (
    <aside
      ref={containerRef}
      className="markdown-toc-panel"
      aria-label={t(
        'auto.components.editor.MarkdownTableOfContentsPanel.27d0a9c49a',
        'Table of contents'
      )}
    >
      <div className="markdown-toc-header">
        <ListTree className="size-3.5 text-muted-foreground" />
        <span>
          {t('auto.components.editor.MarkdownTableOfContentsPanel.06357eea60', 'Table of Contents')}
        </span>
        <div className="markdown-toc-header-actions">
          <div
            className="markdown-toc-level-controls"
            role="group"
            aria-label={t(
              'auto.components.editor.MarkdownTableOfContentsPanel.0dc7b2f05a',
              'Collapse by level'
            )}
          >
            {TOC_LEVELS.map((level) => (
              <Button
                key={level}
                type="button"
                variant="ghost"
                size="icon-xs"
                className="markdown-toc-level-button"
                disabled={!itemsReady}
                aria-label={
                  level === TOC_EXPAND_ALL_LEVEL
                    ? t(
                        'auto.components.editor.MarkdownTableOfContentsPanel.f3de856175',
                        'Expand all heading levels'
                      )
                    : t(
                        'auto.components.editor.MarkdownTableOfContentsPanel.111e66b85d',
                        'Collapse to heading level {{value0}}',
                        { value0: level }
                      )
                }
                title={
                  level === TOC_EXPAND_ALL_LEVEL
                    ? t(
                        'auto.components.editor.MarkdownTableOfContentsPanel.a5daadd68b',
                        'Expand all'
                      )
                    : t(
                        'auto.components.editor.MarkdownTableOfContentsPanel.4680a4b808',
                        'Collapse to H{{value0}}',
                        { value0: level }
                      )
                }
                onClick={() => collapseToLevel(level)}
              >
                H{level}
              </Button>
            ))}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={t(
              'auto.components.editor.MarkdownTableOfContentsPanel.bbe8369097',
              'Close table of contents'
            )}
            title={t(
              'auto.components.editor.MarkdownTableOfContentsPanel.bbe8369097',
              'Close table of contents'
            )}
            onClick={onClose}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </div>
      {virtualized && items.length > 0 ? (
        <VirtualMarkdownTableOfContents
          items={items}
          collapsedIds={collapsedIds}
          renderRow={(item, depth) => (
            <MarkdownTocRow
              item={item}
              depth={depth}
              reserveDisclosureSlot={reserveDisclosureSlot}
              collapsedIds={collapsedIds}
              onNavigate={onNavigate}
              onToggleCollapsed={toggleCollapsed}
              renderChildren={false}
            />
          )}
        />
      ) : (
        <div className="markdown-toc-list scrollbar-editor">
          {items.length > 0 ? (
            items.map((item) => (
              <MarkdownTocRow
                key={item.id}
                collapsedIds={collapsedIds}
                depth={0}
                reserveDisclosureSlot={reserveDisclosureSlot}
                item={item}
                onNavigate={onNavigate}
                onToggleCollapsed={toggleCollapsed}
              />
            ))
          ) : (
            <div className="markdown-toc-empty">
              {t('auto.components.editor.MarkdownTableOfContentsPanel.de3928b6e4', 'No headings')}
            </div>
          )}
        </div>
      )}
      <div
        data-markdown-toc-resize-handle=""
        className={MARKDOWN_TOC_RESIZE_HANDLE_CLASS_NAME}
        role="separator"
        aria-orientation="vertical"
        aria-label={t(
          'auto.components.editor.MarkdownTableOfContentsPanel.8f4d2c1a9b',
          'Resize table of contents'
        )}
        onMouseDown={onResizeStart}
      />
    </aside>
  )
}
