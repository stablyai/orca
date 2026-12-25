import type { MouseEvent } from 'react'
import { CalendarClock } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AutomationWorkspaceProvenance } from '../../../../../../shared/worktree/types'
import { useAutomationProvenanceAvailability } from '../details/WorktreeCardAutomationDetailSection'
import type { WorktreeCardDetailsHoverProps } from '../metadata/worktree-card-meta-types'
import { isSameName } from './hover-agent-lines'
import { HOVER_CARD_LINE, HoverCardGlyph } from './hover-card-line'

type OriginProps = Pick<
  WorktreeCardDetailsHoverProps,
  'automationProvenance' | 'bot' | 'cliProvenance' | 'onOpenAutomation' | 'onOpenAutomationRun'
> & { cardTitle: string | undefined }

/** Who made the workspace. */
export function HoverCardOriginLines({
  automationProvenance,
  bot,
  cliProvenance,
  ...automation
}: OriginProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {automationProvenance ? (
        <AutomationLine provenance={automationProvenance} {...automation} />
      ) : null}
      {bot ? (
        <div className="py-1 text-muted-foreground">
          {t('bots.workspaces.madeBy', 'Made by {{name}}', { name: bot.name })}
        </div>
      ) : null}
      {cliProvenance ? (
        <div className="py-1 text-muted-foreground">
          {t('sidebar.hoverCard.madeWithCli', 'Made with the Orca CLI')}
        </div>
      ) : null}
    </>
  )
}

/** Opens the run, or the automation when the run is gone; plain text when neither can open. */
function AutomationLine({
  provenance,
  cardTitle,
  onOpenAutomation,
  onOpenAutomationRun
}: Pick<OriginProps, 'cardTitle' | 'onOpenAutomation' | 'onOpenAutomationRun'> & {
  provenance: AutomationWorkspaceProvenance
}): React.JSX.Element {
  const t = useTranslate()
  const availability = useAutomationProvenanceAvailability(provenance)
  const open: ((event: MouseEvent) => void) | undefined =
    availability.status !== 'available'
      ? undefined
      : availability.runAvailable
        ? onOpenAutomationRun
        : onOpenAutomation
  const name = provenance.automationNameSnapshot
  const content = (
    <>
      <HoverCardGlyph>
        <CalendarClock className="size-3.5" />
      </HoverCardGlyph>
      <span className="min-w-0 flex-1 break-words">
        {isSameName(name, cardTitle)
          ? t('sidebar.hoverCard.startedByAutomation', 'Started by an automation')
          : t('sidebar.hoverCard.startedBy', 'Started by {{name}}', { name })}
      </span>
    </>
  )
  return open ? (
    <button
      type="button"
      className={cn(HOVER_CARD_LINE, 'outline-none focus-visible:ring-2 focus-visible:ring-ring')}
      onClick={open}
    >
      {content}
    </button>
  ) : (
    <div className="flex gap-2 py-1">{content}</div>
  )
}
