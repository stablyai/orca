// Markdown cut at a height with Show more: the item's description and plain comments.
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import { textCollapses } from '../../../../../../shared/list-overflow'
import { BotItemMarkdown } from '../BotItemMarkdown'
import './bot-item-clamped-text.css'

const CLAMP_LINES = 3
// Fallback when computed line-height is "normal" or unavailable (matches BotItemMarkdown's leading-[19px]).
const FALLBACK_LINE_HEIGHT_PX = 19

function measuredLineHeight(node: HTMLElement): number {
  const parsed = Number.parseFloat(getComputedStyle(node.firstElementChild ?? node).lineHeight)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : FALLBACK_LINE_HEIGHT_PX
}

const TABLE_MARK = 'data-bot-item-clamped-table'

function collapses(node: HTMLElement): boolean {
  const lineHeight = measuredLineHeight(node)
  return textCollapses(node.scrollHeight, CLAMP_LINES * lineHeight, lineHeight)
}

// Tables escape line-clamp, so collapsed ones read as rows; when the rows fit, the grid shows whole.
// Returns whether the body collapses, or null when it has no tables.
function flattenTablesIfCollapsing(root: HTMLElement): boolean | null {
  const wrappers: HTMLElement[] = []
  for (const table of root.querySelectorAll('table')) {
    if (table.parentElement) {
      wrappers.push(table.parentElement)
    }
  }
  if (wrappers.length === 0) {
    return null
  }
  for (const wrapper of wrappers) {
    wrapper.setAttribute(TABLE_MARK, '')
  }
  if (collapses(root)) {
    return true
  }
  for (const wrapper of wrappers) {
    wrapper.removeAttribute(TABLE_MARK)
  }
  return false
}

const STATE_MARK = 'data-bot-item-clamped'

// The cut shortens scrollHeight, so a collapsed body is measured as it lays out uncut. The cut is
// restored in the same task, so nothing paints in between and Show more never drops out.
function collapsesUncut(node: HTMLElement): boolean {
  const cut = node.className
  const state = node.getAttribute(STATE_MARK)
  node.removeAttribute('class')
  node.setAttribute(STATE_MARK, 'idle')
  try {
    return flattenTablesIfCollapsing(node) ?? collapses(node)
  } finally {
    if (cut) {
      node.className = cut
    }
    if (state === null) {
      node.removeAttribute(STATE_MARK)
    } else {
      node.setAttribute(STATE_MARK, state)
    }
  }
}

function unflattenTables(root: HTMLElement): void {
  for (const wrapper of root.querySelectorAll(`[${TABLE_MARK}]`)) {
    wrapper.removeAttribute(TABLE_MARK)
  }
}

export function BotItemClampedText({
  text,
  clampClassName,
  onToggle,
  variant = 'default'
}: {
  text: string
  /** Clamping utility (e.g. line-clamp-3). */
  clampClassName: string
  /** Before Show more or Show less changes the height. */
  onToggle?: () => void
  /** Visual style of the toggle: 'default' for the item description, 'underlined' for plain comments. */
  variant?: 'default' | 'underlined'
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [clamped, setClamped] = useState(false)
  const body = useRef<HTMLDivElement | null>(null)
  const id = useId()
  // Remeasured when the pane narrows or the text's own height changes (an image loads), not only
  // when the text does, so a cut never hides text without Show more.
  useLayoutEffect(() => {
    const node = body.current
    if (!node || open) {
      return
    }
    let collapsed = false
    let width = -1
    const layout = (): void => {
      width = node.clientWidth
      collapsed = collapsesUncut(node)
      setClamped(collapsed)
    }
    layout()
    // The cut fixes a collapsed body's height, so it is remeasured only when its width changes.
    const targets = node.firstElementChild ? [node, node.firstElementChild] : [node]
    const stopObserving = observeElementsResize(targets, () => {
      if (!collapsed || node.clientWidth !== width) {
        layout()
      }
    })
    // Markdown renderers can remount a table wrapper without changing the text.
    const remounts = new MutationObserver(layout)
    remounts.observe(node, { childList: true, subtree: true })
    return () => {
      stopObserving()
      remounts.disconnect()
      unflattenTables(node)
    }
  }, [text, open, clampClassName])
  const label = open
    ? t('bots.items.view.showLess', 'Show less')
    : t('bots.items.view.showMore', 'Show more')
  const toggle = (): void => {
    onToggle?.()
    setOpen(!open)
  }
  return (
    <div>
      <div
        ref={body}
        id={id}
        data-bot-item-clamped={open ? undefined : clamped ? 'overflow' : 'idle'}
        onFocus={
          variant === 'underlined' && clamped && !open
            ? (event) => {
                const node = body.current
                if (
                  node &&
                  event.target instanceof Element &&
                  event.target.matches(':focus-visible') &&
                  (event.target.getBoundingClientRect().top >=
                    node.getBoundingClientRect().bottom - 1 ||
                    node.scrollTop > 0)
                ) {
                  onToggle?.()
                  setOpen(true)
                }
              }
            : undefined
        }
        className={clamped && !open ? cn('overflow-hidden', clampClassName) : undefined}
      >
        <BotItemMarkdown text={text} />
      </div>
      {clamped || open ? (
        variant === 'underlined' ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            className="mt-1 inline-flex cursor-pointer items-center gap-[3px] rounded-[3px] border-0 bg-transparent p-0 text-xs font-semibold leading-4 text-foreground underline underline-offset-2 outline-none transition-colors hover:text-black focus-visible:text-black focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-ring dark:hover:text-white dark:focus-visible:text-white"
            onClick={toggle}
          >
            <span>{label}</span>
            <ChevronRight
              aria-hidden
              className={cn(
                'size-3 shrink-0 transition-transform motion-reduce:transition-none',
                open && 'rotate-90'
              )}
            />
          </button>
        ) : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            className="text-xs font-medium text-foreground hover:underline"
            onClick={toggle}
          >
            {label}
          </button>
        )
      ) : null}
    </div>
  )
}
