// Jump to latest's counterpart: under the item's sticky header once the reader is a pane or more down.
import { useEffect, useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

export function BotItemJumpToTop({
  scrollRef,
  topRef,
  onJump
}: {
  scrollRef: React.RefObject<HTMLElement | null>
  /** A marker at the very top of the scroller's content. */
  topRef: React.RefObject<HTMLElement | null>
  onJump: (top: HTMLElement) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const top = topRef.current
    if (!top || typeof IntersectionObserver === 'undefined') {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => setVisible(entries.at(-1)?.isIntersecting === false),
      { root: scrollRef.current, rootMargin: '100% 0px 0px 0px' }
    )
    observer.observe(top)
    return () => observer.disconnect()
  }, [scrollRef, topRef])
  const name = t('bots.items.view.jumpToTop', 'Jump to top')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={name}
          data-shown={visible}
          inert={!visible}
          aria-hidden={!visible || undefined}
          // Keeps focus where the reader was typing.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => topRef.current && onJump(topRef.current)}
          className="absolute top-full left-1/2 mt-3 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border border-chat-composer-border bg-popover/80 text-popover-foreground shadow-sm hover:bg-popover/95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none data-[shown=false]:pointer-events-none data-[shown=false]:-translate-y-1 data-[shown=false]:opacity-0 data-[shown=true]:backdrop-blur-md motion-safe:[transition:opacity_150ms_var(--ease-out),translate_150ms_var(--ease-out),background-color_150ms_var(--ease-out)] dark:border-white/18 dark:bg-secondary/95 dark:hover:bg-accent"
        >
          <ArrowUp className="size-4" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {name}
      </TooltipContent>
    </Tooltip>
  )
}
