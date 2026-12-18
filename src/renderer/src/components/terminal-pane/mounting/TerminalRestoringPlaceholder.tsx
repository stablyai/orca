import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { PaneCard } from '@/components/tab-group/panel/PaneCard'

/** Fills a terminal tab's slot while startup restoration holds its pane unmounted. */
export function TerminalRestoringPlaceholder(): React.JSX.Element {
  const t = useTranslate()
  return (
    <PaneCard
      className="absolute inset-0"
      surfaceClassName="items-center justify-center bg-background text-sm text-muted-foreground"
      cardProps={{
        role: 'status',
        'aria-live': 'polite'
      }}
      data-terminal-restoring-placeholder=""
    >
      <div className="flex items-center gap-2">
        <Loader2 className="size-4 animate-spin" />
        {t(
          'auto.components.terminal.pane.TerminalRestoringPlaceholder.restoring',
          'Restoring terminal…'
        )}
      </div>
    </PaneCard>
  )
}
