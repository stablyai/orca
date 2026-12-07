// Markdown cut at a height with Show more: the item's description and plain comments.
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import { textCollapses } from '../../../../../../shared/list-overflow'
import { BotItemMarkdown } from '../BotItemMarkdown'
import './bot-item-clamped-text.css'

function markOverflowingTables(root: HTMLElement): HTMLElement[] {
  const marked: HTMLElement[] = []
  for (const table of root.querySelectorAll('table')) {
    const wrapper = table.parentElement
    if (!wrapper) {
      continue
    }
    const bodyRows = table.querySelectorAll('tbody > tr').length
    let priorBlocks = 0
    for (let prev = wrapper.previousElementSibling; prev; prev = prev.previousElementSibling) {
      priorBlocks += 1
    }
    if (bodyRows >= 3 || (priorBlocks >= 1 && bodyRows >= 2) || priorBlocks >= 2) {
      wrapper.setAttribute('data-bot-item-clamped-table', '')
      marked.push(wrapper)
    }
  }
  return marked
}

const CLAMP_LINES = 3
// Fallback when computed line-height is "normal" or unavailable (matches BotItemMarkdown's leading-[19px]).
const FALLBACK_LINE_HEIGHT_PX = 19

function measuredLineHeight(node: HTMLElement): number {
  const parsed = Number.parseFloat(getComputedStyle(node.firstElementChild ?? node).lineHeight)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : FALLBACK_LINE_HEIGHT_PX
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
    const markedTables = markOverflowingTables(node)
    const measure = (): void => {
      const lineHeight = measuredLineHeight(node)
      setClamped(textCollapses(node.scrollHeight, CLAMP_LINES * lineHeight, lineHeight))
    }
    measure()
    const targets = node.firstElementChild ? [node, node.firstElementChild] : [node]
    const stopObserving = observeElementsResize(targets, measure)
    return () => {
      stopObserving()
      for (const wrapper of markedTables) {
        wrapper.removeAttribute('data-bot-item-clamped-table')
      }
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
