import { useEffect, useState } from 'react'
import { ArrowDownToLine, Ban } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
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
      className={cn(
        'pointer-events-none fixed inset-0 z-[100] flex items-center justify-center animate-in fade-in duration-100 motion-reduce:animate-none',
        allowed
          ? 'border-2 border-theme-accent bg-theme-accent/[0.04] dark:bg-theme-accent/[0.03]'
          : 'bg-background/45',
        allowed && isMac && 'rounded-lg'
      )}
    >
      <div
        className={cn(
          'flex items-center gap-2 rounded-full border bg-popover px-3.5 py-1.5 text-xs font-medium shadow-floating',
          allowed
            ? 'border-theme-accent/35 text-popover-foreground'
            : 'border-floating-border text-muted-foreground'
        )}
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
