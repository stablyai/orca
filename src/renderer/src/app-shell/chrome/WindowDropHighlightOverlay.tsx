import { useEffect, useState } from 'react'
import { ArrowDownToLine, Ban } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type {
  WindowDropHighlight,
  WindowDropLabel
} from '../../../../shared/window-ownership/window-ownership-contracts'
import { isMac } from './app-window-chrome'

function dropText(t: ReturnType<typeof useTranslate>, label: WindowDropLabel | undefined): string {
  if (!label) {
    return t('window.dropHighlight.dropHere', 'Drop here')
  }
  if (label.kind === 'name') {
    return t('window.dropHighlight.dropNamed', 'Drop {{name}} here', { name: label.name })
  }
  const { count } = label
  switch (label.of) {
    case 'bots':
      return t('window.dropHighlight.dropBots', 'Drop {{count}} bots here', { count })
    case 'workspaces':
      return t('window.dropHighlight.dropWorkspaces', 'Drop {{count}} workspaces here', { count })
    case 'items':
      return t('window.dropHighlight.dropItems', 'Drop {{count}} items here', { count })
  }
}

export function WindowDropHighlightOverlay(): React.JSX.Element | null {
  const t = useTranslate()
  const [highlight, setHighlight] = useState<WindowDropHighlight | null>(null)

  useEffect(() => window.api?.ownership?.onDropHighlightChanged?.(setHighlight), [])

  if (!highlight) {
    return null
  }

  const allowed = highlight.state === 'allowed'
  return (
    <div
      aria-hidden="true"
      data-window-drop-highlight={highlight.state}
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
            <span>{dropText(t, highlight.label)}</span>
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
