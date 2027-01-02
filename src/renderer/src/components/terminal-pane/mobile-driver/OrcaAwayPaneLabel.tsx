import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { retryOrcaNow } from '@/runtime/orca-away/orca-away-status'

/** Top edge of the typing line on screen; null when it is scrolled out of view. */
function typingLineTop({ terminal }: Pick<ManagedPane, 'terminal'>): number | null {
  const screen = terminal.element?.querySelector('.xterm-screen')?.getBoundingClientRect()
  const { baseY, cursorY, viewportY } = terminal.buffer.active
  const row = baseY + cursorY - viewportY
  return screen && row < terminal.rows ? screen.top + (row * screen.height) / terminal.rows : null
}

// Orca's return rebuilds the terminal under the label, so the choice outlives the pane for one gap.
const placement = { gap: 0, atBottomByLeaf: new Map<string, boolean>() }

/** Floats over the terminal, so its rows and columns stay as they are. */
export function OrcaAwayPaneLabel({
  pane,
  gap
}: {
  pane: Pick<ManagedPane, 'terminal' | 'leafId'>
  gap: number
}): ReactElement {
  const t = useTranslate()
  const ref = useRef<HTMLDivElement>(null)
  const [atBottom, setAtBottom] = useState(false)
  // Chosen once: a label that follows the typing line would jump.
  useLayoutEffect(() => {
    if (placement.gap !== gap) {
      placement.gap = gap
      placement.atBottomByLeaf.clear()
    }
    const top = typingLineTop(pane)
    const chosen =
      placement.atBottomByLeaf.get(pane.leafId) ??
      (top !== null && ref.current !== null && top < ref.current.getBoundingClientRect().bottom)
    placement.atBottomByLeaf.set(pane.leafId, chosen)
    setAtBottom(chosen)
  }, [pane, gap])
  return (
    <div
      ref={ref}
      role="status"
      className={cn(
        'absolute right-2 z-30 flex items-center gap-1 rounded-md border border-border bg-popover py-0.5 pr-0.5 pl-2 text-xs text-foreground shadow-sm',
        atBottom
          ? 'bottom-2'
          : 'top-[calc(var(--orca-pane-title-height)+var(--orca-pane-top-banner-height,0px)+0.5rem)]'
      )}
    >
      <span className="text-muted-foreground">
        {t('terminal.orcaReconnecting', 'Reconnecting…')}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs-compact"
        onClick={() => {
          retryOrcaNow()
          pane.terminal.focus()
        }}
      >
        {t('auto.startup.webHostUnreachable.retry', 'Retry now')}
      </Button>
    </div>
  )
}
