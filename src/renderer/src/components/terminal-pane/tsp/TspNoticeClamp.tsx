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
  // Watches the DOM, as child text updates skip this row; `content` covers a row that mounted empty.
  useLayoutEffect(() => {
    const root = ref.current
    if (!enabled || open || !root) {
      return
    }
    const measure = (): void =>
      setOverflows(
        Array.from(root.querySelectorAll('[data-tsp-kind="text"]')).some(
          (text) => text.scrollHeight > text.clientHeight + 1
        )
      )
    measure()
    const mutations = new MutationObserver(measure)
    mutations.observe(root, { subtree: true, childList: true, characterData: true })
    const resizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    resizes?.observe(root)
    return () => {
      mutations.disconnect()
      resizes?.disconnect()
    }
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
