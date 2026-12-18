// Status banner shown at the top of Bot Settings when a migration needs attention or setup.
import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../../shared/bot-types'

export function BotSettingsMoveBanner({
  move,
  onOpenComputer
}: {
  move: Bot['move']
  onOpenComputer: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const message =
    move?.phase === 'moved'
      ? t('bots.move.rootMoved', 'Moved to {{computer}}', { computer: move.peerComputerName })
      : move?.phase === 'confirming' || move?.phase === 'uncertain'
        ? t('bots.move.rootUncertain', 'Move with {{computer}} needs finishing', {
            computer: move.peerComputerName
          })
        : move?.phase === 'paused-moving'
          ? t('bots.move.rootMoving', 'Paused while moving to {{computer}}', {
              computer: move.peerComputerName
            })
          : move?.phase === 'moved-here' && !move.checklistDismissedAt
            ? t('bots.move.rootChecklist', 'Finish setup after moving from {{computer}}', {
                computer: move.peerComputerName
              })
            : null

  if (!message) {
    return null
  }
  return (
    <div className="flex items-center gap-2 rounded-[10px] border border-status-warning-border bg-status-warning-background px-3 py-2 text-xs">
      <AlertTriangle className="size-3.5 shrink-0 text-status-warning" />
      <span className="min-w-0 flex-1 text-foreground">{message}</span>
      <Button type="button" variant="outline" size="xs" onClick={onOpenComputer}>
        {t('bots.move.openComputer', 'Computer')}
      </Button>
    </div>
  )
}
