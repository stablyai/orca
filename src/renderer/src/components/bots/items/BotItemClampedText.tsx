// Markdown cut at a height with Show more: the item's description.
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BotItemMarkdown } from './BotItemMarkdown'
import { BotItemMoreButton } from './BotItemMoreButton'

export function BotItemClampedText({
  text,
  clampClassName,
  onToggle
}: {
  text: string
  /** The cut's max height. */
  clampClassName: string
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
  return (
    <div>
      <div ref={body} id={id} className={open ? undefined : cn('overflow-hidden', clampClassName)}>
        <BotItemMarkdown text={text} />
      </div>
      {clamped || open ? (
        <BotItemMoreButton
          up={open}
          className="mt-1"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => {
            onToggle?.()
            setOpen(!open)
          }}
        >
          {open
            ? t('bots.items.view.showLess', 'Show less')
            : t('bots.items.view.showMore', 'Show more')}
        </BotItemMoreButton>
      ) : null}
    </div>
  )
}
