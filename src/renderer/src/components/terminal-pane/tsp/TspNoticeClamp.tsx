// Long transcript notices (omp's MCP status lines) show their first lines under a Show more toggle.
import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { keepTerminalFocus } from './tsp-click-action'

/** Clamps a notice row's text to whole lines (CSS line-clamp on its `text` children). */
export const TSP_NOTICE_CLAMP_CLASS = '[&_[data-tsp-kind=text]]:line-clamp-3'

export function useTspNoticeClamp(
  enabled: boolean,
  content: unknown
): {
  ref: React.RefObject<HTMLDivElement | null>
  clamped: boolean
  open: boolean
  toggle: (() => void) | undefined
} {
  const ref = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)
  // Re-measured when the notice's content changes while clamped.
  useLayoutEffect(() => {
    if (!enabled || open) {
      return
    }
    const text = ref.current?.querySelector('[data-tsp-kind="text"]')
    setOverflows(text ? text.scrollHeight > text.clientHeight + 1 : false)
  }, [enabled, open, content])
  return {
    ref,
    clamped: enabled && !open,
    open,
    toggle: enabled && overflows ? () => setOpen(!open) : undefined
  }
}

export function TspNoticeToggle({
  open,
  onToggle
}: {
  open: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const Chevron = open ? ChevronUp : ChevronDown
  return (
    <button
      type="button"
      aria-expanded={open}
      onMouseDown={keepTerminalFocus}
      onClick={(event) => {
        event.stopPropagation()
        onToggle()
      }}
      className="flex shrink-0 items-center gap-0.5 self-end rounded-md px-1 text-xs text-chat-foreground-faint transition-colors hover:text-chat-foreground-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {open
        ? t('components.terminal-pane.tsp.notice.showLess', 'Show less')
        : t('components.terminal-pane.tsp.notice.showMore', 'Show more')}
      <Chevron aria-hidden className="size-3.5" />
    </button>
  )
}
