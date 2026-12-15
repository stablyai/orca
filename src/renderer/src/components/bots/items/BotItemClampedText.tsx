// Markdown cut at a height with Show more: the item's description and plain comments.
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { BotFoldChevron } from '../BotFoldChevron'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotItemMarkdown } from './BotItemMarkdown'

export function BotItemClampedText({
  text,
  onToggle
}: {
  text: string
  /** Before Show more or Show less changes the height. */
  onToggle?: () => void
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
          clamped && !open
            ? (event) => {
                const node = body.current
                if (
                  node &&
                  event.target instanceof Element &&
                  event.target.matches(':focus-visible') &&
                  (event.target.getBoundingClientRect().bottom >
                    node.getBoundingClientRect().bottom - 16 ||
                    node.scrollTop > 0)
                ) {
                  onToggle?.()
                  setOpen(true)
                }
              }
            : undefined
        }
        className={cn(
          !open && 'max-h-[57px] overflow-hidden',
          !open && clamped && 'mask-b-from-[calc(100%-1rem)]'
        )}
      >
        <BotItemMarkdown text={text} />
      </div>
      {clamped || open ? (
        <Button
          type="button"
          variant="link-quiet"
          size="inlineText"
          aria-expanded={open}
          aria-controls={id}
          className="mt-1 flex min-h-5"
          onClick={toggle}
        >
          <BotFoldChevron open={open} className="size-3 text-inherit" />
          {label}
        </Button>
      ) : null}
    </div>
  )
}
