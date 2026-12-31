import { ListTree } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const REPLY = '[data-native-chat-message-author="agent"] [data-native-chat-find-entry]'
const HEADINGS = 'h1,h2,h3,h4,h5,h6'

// Repeated titles and streamed edits keep separate, stable buttons for each mounted heading.
const headingKeys = new WeakMap<HTMLElement, number>()
let nextHeadingKey = 1

type Section = { key: number; node: HTMLElement; level: number; title: string }
type Outline = { sections: Section[]; active: number }
const CLOSED: Outline = { sections: [], active: 0 }

// Use the reply occupying the most space on screen. Read only mounted prose, never tool output,
// prompts or unrendered Markdown that might still be inside a fence.
function readOutline(scroller: HTMLElement, open: boolean): Outline | null {
  if (!scroller.querySelector(`${REPLY} :is(${HEADINGS})`)) {
    return null
  }
  const viewport = scroller.getBoundingClientRect()
  let reply: HTMLElement | undefined
  let largest = 0
  for (const entry of scroller.querySelectorAll<HTMLElement>(REPLY)) {
    const box = entry.getBoundingClientRect()
    const height = Math.min(box.bottom, viewport.bottom) - Math.max(box.top, viewport.top)
    if (height > largest) {
      largest = height
      reply = entry
    }
  }
  if (!reply) {
    return null
  }
  const sections: Section[] = []
  let active = 0
  for (const node of reply.querySelectorAll<HTMLElement>(HEADINGS)) {
    const title = node.textContent?.trim()
    if (!title) {
      continue
    }
    if (!open) {
      return CLOSED
    }
    if (node.getBoundingClientRect().top <= viewport.top + 24) {
      active = sections.length
    }
    let key = headingKeys.get(node)
    if (key === undefined) {
      key = nextHeadingKey++
      headingKeys.set(node, key)
    }
    sections.push({ key, node, level: Number(node.tagName[1]), title })
  }
  return sections.length > 0 ? { sections, active } : null
}

function sameOutline(a: Outline | null, b: Outline | null): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.active !== b.active || a.sections.length !== b.sections.length) {
    return false
  }
  return a.sections.every(
    (section, index) =>
      section.node === b.sections[index].node && section.title === b.sections[index].title
  )
}

function observeOutline(
  scroller: HTMLElement,
  open: boolean,
  onChange: (next: Outline | null) => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const refresh = (): void => {
    timer = undefined
    onChange(readOutline(scroller, open))
  }
  // Coalesce streaming chunks and window changes without waiting for a long answer to finish.
  const schedule = (): void => {
    if (timer === undefined) {
      timer = setTimeout(refresh, 100)
    }
  }
  const changes = new MutationObserver(schedule)
  changes.observe(scroller, { childList: true, subtree: true, characterData: open })
  const sizes = new ResizeObserver(schedule)
  sizes.observe(scroller)
  scroller.addEventListener('scroll', schedule)
  refresh()
  return () => {
    clearTimeout(timer)
    changes.disconnect()
    sizes.disconnect()
    scroller.removeEventListener('scroll', schedule)
  }
}

export type NativeChatReplyOutlineProps = {
  scrollRef: RefObject<HTMLDivElement | null>
  scrollMessageToTop: (element: HTMLElement, edge: 'start', inset: number) => void
}

export function NativeChatReplyOutline({
  scrollRef,
  scrollMessageToTop
}: NativeChatReplyOutlineProps): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [outline, setOutline] = useState<Outline | null>(null)
  const activeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    return observeOutline(scroller, open, (next) => {
      setOutline((previous) => (sameOutline(previous, next) ? previous : next))
      if (!next) {
        setOpen(false)
      }
    })
  }, [scrollRef, open])
  useEffect(() => {
    activeButton.current?.scrollIntoView({ block: 'nearest' })
  }, [outline?.active])

  if (!outline) {
    return null
  }
  const label = t('components.native-chat.replyOutline', 'Reply outline')
  const { sections, active } = outline
  const minLevel = sections.reduce((level, entry) => Math.min(level, entry.level), 6)
  const jump = (heading: HTMLElement): void => {
    if (!scrollRef.current?.contains(heading)) {
      return
    }
    setOpen(false)
    scrollMessageToTop(heading, 'start', -12)
    heading.animate(
      [{ backgroundColor: 'var(--accent)' }, { backgroundColor: 'transparent' }],
      1100
    )
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost-muted"
          size="icon-xs"
          className="pointer-events-auto absolute right-2.5 top-2 z-20"
          aria-label={label}
          title={label}
        >
          <ListTree className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="left"
        align="start"
        sideOffset={6}
        tone="menu"
        className="w-64"
        aria-label={label}
      >
        <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{label}</div>
        <nav
          aria-label={label}
          className="scrollbar-sleek max-h-72 overflow-y-auto overscroll-contain"
        >
          {sections.map(({ key, node, title, level }, index) => (
            <button
              key={key}
              type="button"
              ref={active === index ? activeButton : undefined}
              aria-current={active === index ? 'location' : undefined}
              onClick={() => jump(node)}
              className={cn(
                'block w-full truncate rounded-sm px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring',
                active === index && 'bg-accent font-medium text-accent-foreground'
              )}
              style={{ paddingInlineStart: 8 + (level - minLevel) * 12 }}
              title={title}
            >
              {title}
            </button>
          ))}
        </nav>
      </PopoverContent>
    </Popover>
  )
}
