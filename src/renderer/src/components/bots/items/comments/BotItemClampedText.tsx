// Markdown cut at a height with Show more: the item's description and plain comments.
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { observeElementsResize } from '@/lib/dom/shared-resize-observer'
import { textCollapses } from '../../../../../../shared/list-overflow'
import { hasNativeChatVisualDirective } from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { botItemCommentFiles } from '../../../../../../shared/bots/items/bot-item-comment-files'
import { BotItemMarkdown } from '../BotItemMarkdown'
import {
  useBotItemVisualHost,
  type BotItemVisualRenderMode,
  type BotItemVisualSource
} from '../BotItemInlineVisual'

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
  variant = 'default',
  visualSource: visualSourceProp,
  enableVisuals = false
}: {
  text: string
  /** The cut's max height. */
  clampClassName: string
  /** Before Show more or Show less changes the height. */
  onToggle?: () => void
  /** Visual style of the toggle: 'default' for the item description, 'underlined' for plain comments. */
  variant?: 'default' | 'underlined'
  /** Visual source for `::orca-visual` directives; only expanded state mounts iframes. */
  visualSource?: BotItemVisualSource | null
  /** Derive visual source from `BotItemVisualHostContext` and `text` attachments when `visualSource` is omitted. */
  enableVisuals?: boolean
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
    const measure = (): void => {
      const lineHeight = measuredLineHeight(node)
      setClamped(textCollapses(node.scrollHeight, CLAMP_LINES * lineHeight, lineHeight))
    }
    measure()
    const targets = node.firstElementChild ? [node, node.firstElementChild] : [node]
    return observeElementsResize(targets, measure)
  }, [text, open])
  const visualHost = useBotItemVisualHost()
  const derivedVisualSource = useMemo<BotItemVisualSource | null>(
    () =>
      enableVisuals && visualSourceProp === undefined && visualHost
        ? { ...visualHost, files: botItemCommentFiles(text).files }
        : null,
    [enableVisuals, text, visualHost, visualSourceProp]
  )
  const visualSource = visualSourceProp === undefined ? derivedVisualSource : visualSourceProp
  const hasVisual = Boolean(visualSource) && hasNativeChatVisualDirective(text)
  const expand = useCallback((): void => {
    onToggle?.()
    setOpen(true)
  }, [onToggle])
  const visuals = useMemo<BotItemVisualRenderMode | undefined>(() => {
    if (!visualSource || !hasVisual) {
      return undefined
    }
    return open
      ? { mode: 'expanded', source: visualSource }
      : { mode: 'collapsed', onExpand: expand }
  }, [expand, hasVisual, open, visualSource])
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
        <BotItemMarkdown text={text} visuals={visuals} />
      </div>
      {clamped || open || hasVisual ? (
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
