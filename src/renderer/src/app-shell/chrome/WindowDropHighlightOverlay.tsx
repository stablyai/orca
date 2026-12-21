import { useEffect, useState } from 'react'
import { ArrowDownToLine, Ban } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { WindowDropHighlightState } from '../../../../shared/window-ownership/window-ownership-contracts'
import { isMac } from './app-window-chrome'

export function WindowDropHighlightOverlay(): React.JSX.Element | null {
  const t = useTranslate()
  const [state, setState] = useState<WindowDropHighlightState | null>(null)

  useEffect(() => {
    const subscribe = window.api?.ownership?.onDropHighlightChanged
    return subscribe
      ? subscribe((next) => setState((prev) => (prev === next ? prev : next)))
      : undefined
  }, [])

  if (!state) {
    return null
  }

  const allowed = state === 'allowed'
  return (
    <div
      aria-hidden="true"
      data-window-drop-highlight={state}
      className={
        allowed
          ? `pointer-events-none fixed inset-0 z-[100] flex items-center justify-center border-2 border-theme-accent bg-theme-accent/[0.04] dark:bg-theme-accent/[0.03] animate-in fade-in duration-100 motion-reduce:animate-none ${isMac ? 'rounded-lg' : ''}`
          : 'pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-background/45 animate-in fade-in duration-100 motion-reduce:animate-none'
      }
    >
      <div
        className={
          allowed
            ? 'flex items-center gap-2 rounded-full border border-theme-accent/35 bg-popover px-3.5 py-1.5 text-xs font-medium text-popover-foreground shadow-floating'
            : 'flex items-center gap-2 rounded-full border border-floating-border bg-popover px-3.5 py-1.5 text-xs font-medium text-muted-foreground shadow-floating'
        }
      >
        {allowed ? (
          <>
            <ArrowDownToLine className="size-3.5 text-theme-accent" />
            <span>{t('window.dropHighlight.dropHere', 'Drop here')}</span>
          </>
        ) : (
          <>
            <Ban className="size-3.5 text-muted-foreground" />
            <span>{t('window.dropHighlight.cannotDropHere', "Can't drop here")}</span>
          </>
        )}
      </div>
    </div>
  )
}
