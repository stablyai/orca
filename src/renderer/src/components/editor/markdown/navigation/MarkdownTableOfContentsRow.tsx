import { ChevronRight } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { MarkdownTocItem } from './markdown-table-of-contents'
import { isMarkdownTocItemExpanded } from './markdown-toc-collapse-state'

const TOC_INDENT_BASE_PX = 12
const TOC_INDENT_STEP_PX = 12

export function MarkdownTocRow({
  renderChildren = true,
  collapsedIds,
  activeId,
  depth,
  item,
  onNavigate,
  onToggleCollapsed
}: {
  renderChildren?: boolean
  collapsedIds: ReadonlySet<string>
  activeId?: string | null
  depth: number
  item: MarkdownTocItem
  onNavigate: (id: string) => void
  onToggleCollapsed: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const hasChildren = item.children.length > 0
  const expanded = isMarkdownTocItemExpanded(collapsedIds, item)
  // Parent chevrons supply the base inset; keep it only on root rows to avoid flush titles at the panel edge.
  const rowPaddingLeft = hasChildren
    ? depth === 0
      ? TOC_INDENT_BASE_PX
      : depth * TOC_INDENT_STEP_PX
    : TOC_INDENT_BASE_PX + depth * TOC_INDENT_STEP_PX

  return (
    <>
      <div
        className="markdown-toc-row"
        data-active={item.id === activeId ? 'true' : undefined}
        aria-current={item.id === activeId ? 'location' : undefined}
        style={{ paddingLeft: rowPaddingLeft }}
      >
        {hasChildren ? (
          <button
            type="button"
            className="markdown-toc-disclosure"
            aria-label={
              expanded
                ? t(
                    'auto.components.editor.MarkdownTableOfContentsPanel.97ad46f11f',
                    'Collapse {{value0}}',
                    { value0: item.title }
                  )
                : t(
                    'auto.components.editor.MarkdownTableOfContentsPanel.65b036a6c8',
                    'Expand {{value0}}',
                    { value0: item.title }
                  )
            }
            aria-expanded={expanded}
            onClick={() => onToggleCollapsed(item.id)}
          >
            <ChevronRight
              className={cn(
                'size-3 shrink-0 text-muted-foreground transition-transform',
                expanded && 'rotate-90'
              )}
            />
          </button>
        ) : null}
        <button
          type="button"
          className="markdown-toc-title-button"
          onClick={() => onNavigate(item.id)}
        >
          <span className="markdown-toc-title">{item.title}</span>
        </button>
      </div>
      {renderChildren && hasChildren ? (
        <Collapse open={expanded}>
          {item.children.map((child) => (
            <MarkdownTocRow
              key={child.id}
              collapsedIds={collapsedIds}
              activeId={activeId}
              depth={depth + 1}
              item={child}
              onNavigate={onNavigate}
              onToggleCollapsed={onToggleCollapsed}
            />
          ))}
        </Collapse>
      ) : null}
    </>
  )
}
