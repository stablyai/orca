import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotItemMarkdown } from './BotItemMarkdown'

export function BotItemClampedText({
  text,
  onToggle,
  variant = 'default'
}: {
  text: string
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
  const reveal = useRef<Element | null>(null)
  // Keyboard focus can move before the preview changes height, leaving a link or Show more offscreen.
  useLayoutEffect(() => {
    const target = reveal.current
    reveal.current = null
    if (!target || target !== document.activeElement) {
      return
    }
    const scroller = target.closest<HTMLElement>('[data-bot-item-activity-scroll]')
    if (!scroller) {
      return
    }
    const rect = target.getBoundingClientRect()
    const view = scroller.getBoundingClientRect()
    const sticky = Number.parseFloat(scroller.style.scrollPaddingTop) || 0
    if (open && body.current && !body.current.contains(target) && rect.bottom > view.bottom - 20) {
      // Keep the start of a long expansion in view instead of chasing Show less past the new text.
      const article = target.closest<HTMLElement>('[role="article"]')
      const focus = article ?? scroller
      focus.focus({ preventScroll: true })
      const start = article ?? body.current
      start.scrollIntoView({ block: 'start', inline: 'nearest' })
    } else if (rect.top < view.top + sticky + 4 || rect.bottom > view.bottom - 20) {
      target.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [open])
  // Images can finish loading inside a preview whose outer height stays fixed.
  useLayoutEffect(() => {
    const node = body.current
    if (!node || open) {
      return
    }
    // Chromium can restore the old hidden link's offset on collapse.
    node.scrollTop = 0
    const measure = (): void => setClamped(node.scrollHeight > node.clientHeight + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    if (node.firstElementChild) {
      observer.observe(node.firstElementChild)
    }
    return () => observer.disconnect()
  }, [text, open])
  const label = open
    ? t('bots.items.view.showLess', 'Show less')
    : t('bots.items.view.showMore', 'Show more')
  const toggle = (event: React.MouseEvent<HTMLButtonElement>): void => {
    if (open || event.currentTarget.matches(':focus-visible')) {
      reveal.current = event.currentTarget
    }
    onToggle?.()
    setOpen(!open)
  }
  return (
    <div>
      <div
        ref={body}
        id={id}
        onFocus={
          clamped && !open
            ? (event) => {
                const node = body.current
                if (
                  node &&
                  event.target instanceof Element &&
                  event.target.matches(':focus-visible') &&
                  (event.target.getBoundingClientRect().bottom >
                    node.getBoundingClientRect().bottom ||
                    node.scrollTop > 0)
                ) {
                  reveal.current = event.target
                  onToggle?.()
                  setOpen(true)
                }
              }
            : undefined
        }
        className={open ? undefined : 'line-clamp-3 max-h-20'}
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
