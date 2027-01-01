// A live automation linked to an item, by its label; its card says what it waits for, until when, and
// cancels a wait still waiting, as the chat's and panel's wait rows do.
import { Hourglass } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import type { Bot } from '#shared/bot-types'
import type { BotAutomationFacts } from '#shared/bots/automations/bot-automation-rows'
import type { BotItemLinkRow } from '#shared/bots/items/bot-item-link-rows'
import {
  itemAutomationRowLabel,
  stripLeadingWaitPrefix
} from '#shared/automations/automation-wait-label'
import { deleteAutomationForTarget } from '../../../automations/hosts/automation-host-client'
import { botAutomationWhen } from '../../automations/bot-automation-when'
import { botErrorMessage } from '../../core/bot-presentation'
import { waitRowDetail } from '../../automations/bot-wait-copy'
import { useBotActivity } from '../../work/use-bot-activity'
import { BotItemChipButton as ChipButton } from './BotItemChipButton'

type AutomationRow = Extract<BotItemLinkRow, { kind: 'automation' }>

/** The linked automation as the host lists it now, and whether it is a wait still waiting. */
export function useItemAutomation(
  bot: Bot,
  ref: string
): { facts: BotAutomationFacts | null; waiting: boolean } {
  const activity = useBotActivity(bot)
  const wait = activity.waits?.find((row) => row.automation.id === ref)
  const listed = wait ?? activity.automations.find((row) => row.automation.id === ref)
  return { facts: listed?.automation ?? null, waiting: Boolean(wait) }
}

/** The chip label; the host's triggers for it, else the Activity read's, so an older host still names it. */
export function itemAutomationLabel(
  row: AutomationRow,
  facts: BotAutomationFacts | null,
  t: Translate
): string {
  return itemAutomationRowLabel(
    { name: row.name ?? facts?.name ?? null, on: row.on ?? facts?.on },
    t
  )
}

export function ItemAutomationChip({
  bot,
  row
}: {
  bot: Bot
  row: AutomationRow
}): React.JSX.Element {
  const t = useTranslate()
  const { facts, waiting } = useItemAutomation(bot, row.ref)
  const label = itemAutomationLabel(row, facts, t)
  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const suppressFocusPreview = useRef(false)
  const card = <ItemAutomationCard bot={bot} label={label} facts={facts} waiting={waiting} />
  // Hover previews the card; a click or Enter opens it as a popover, whose Cancel keyboard focus
  // reaches (a hover card takes its controls out of the tab order).
  return (
    <Popover
      open={pinned}
      onOpenChange={(next) => {
        setPinned(next)
        setHovered(false)
      }}
    >
      <HoverCard
        openDelay={400}
        closeDelay={100}
        open={hovered && !pinned}
        onOpenChange={setHovered}
      >
        <HoverCardTrigger
          asChild
          onFocus={(event) => {
            if (suppressFocusPreview.current) {
              suppressFocusPreview.current = false
              event.preventDefault()
            }
          }}
        >
          <PopoverTrigger asChild>
            <ChipButton
              icon={<Hourglass className="size-3.5 text-muted-foreground" />}
              label={label}
              tooltip={false}
            />
          </PopoverTrigger>
        </HoverCardTrigger>
        <HoverCardContent side="bottom" align="start" variant="row-details">
          {card}
        </HoverCardContent>
      </HoverCard>
      <PopoverContent
        aria-label={label}
        side="bottom"
        align="start"
        className="w-64"
        onCloseAutoFocus={() => {
          // Returning focus to the chip on Escape must not immediately re-preview the hover card.
          suppressFocusPreview.current = true
          queueMicrotask(() => {
            suppressFocusPreview.current = false
          })
        }}
      >
        <div className="p-2.5 text-xs leading-4 [overflow-wrap:anywhere]">{card}</div>
      </PopoverContent>
    </Popover>
  )
}

function ItemAutomationCard({
  bot,
  label,
  facts,
  waiting
}: {
  bot: Bot
  label: string
  facts: BotAutomationFacts | null
  waiting: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [cancelling, setCancelling] = useState(false)
  const when = facts ? botAutomationWhen(facts) : ''
  const cancel = (): void => {
    if (!facts) {
      return
    }
    setCancelling(true)
    void deleteAutomationForTarget({ id: facts.id, runContext: null }, botTarget(bot))
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setCancelling(false))
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="flex items-start gap-1.5 text-foreground">
        <span className="flex h-4 shrink-0 items-center">
          <Hourglass className="size-3 text-agent-working" />
        </span>
        <span className="min-w-0 font-medium">{label}</span>
      </p>
      {when ? (
        <p className="text-foreground">
          <span className="text-muted-foreground">
            {t('components.native-chat.automationRun.waitsFor', 'Waits for')}{' '}
          </span>
          {when}
        </p>
      ) : null}
      {facts?.once ? <p className="text-foreground">{waitRowDetail(facts.once)}</p> : null}
      {waiting ? (
        <div className="pt-1.5">
          <Button
            variant="outline"
            size="xs"
            disabled={cancelling}
            onClick={cancel}
            aria-label={t('bots.waits.cancelNamed', 'Cancel waiting for {{name}}', {
              name: stripLeadingWaitPrefix(label)
            })}
          >
            {t('bots.waits.cancel', 'Cancel')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
