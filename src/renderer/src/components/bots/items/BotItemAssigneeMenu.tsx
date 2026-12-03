// Assignee selector for a bot item: lets the owner hand an open item to another long-lived bot on
// the same host (waking it) or to themselves ("You", without waking a bot). Never lists workers.
import { createContext, useEffect, useState } from 'react'
import { Check, ChevronDown, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useHostBots } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../../shared/bot-types'
import { BOTS_ITEM_REASSIGN_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import {
  botItemAssignee,
  isOpenBotItemStatus,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import { BotAvatar } from '../BotAvatar'
import { botHostTakes } from '../bot-host-capability'
import { botErrorMessage } from '../bot-presentation'
import { rereadBotItemView } from './use-bot-item-view'

export const BotItemHostBotsContext = createContext<readonly Bot[]>([])
export function useBotItemHostOwnership(bot: Bot, ownerBotId: string) {
  const hostBots = useHostBots(bot.hostId)
  return { hostBots, owningBot: hostBots.find((e) => e.id === ownerBotId) ?? bot }
}
export function useFollowReassignedItem(
  { hostId, id }: Pick<Bot, 'hostId' | 'id'>,
  ownerBotId: string | undefined,
  uid: string
): void {
  useEffect(() => {
    if (!ownerBotId || ownerBotId === id) {
      return
    }
    return onBotsChanged(() => rereadBotItemView({ hostId, id }, uid), hostId, {
      botId: ownerBotId,
      kinds: ['items', 'workers', 'automations']
    })
  }, [hostId, id, ownerBotId, uid])
}
export type BotItemReassignChoice = { kind: 'bot'; botId: string } | { kind: 'owner' }
const OWNER_GLYPH = (
  <span className="flex size-4 shrink-0 items-center justify-center rounded border border-border bg-muted text-muted-foreground">
    <UserRound className="size-2.5" aria-hidden />
  </span>
)
export function BotItemAssigneeRow(props: { bot: Bot; item: BotItem; disabled?: boolean }) {
  const t = useTranslate()
  return (
    <>
      <dt className="leading-6 text-muted-foreground">
        {t('bots.items.field.assignee', 'Assignee')}
      </dt>
      <dd className="flex h-6 min-w-0 items-center">
        <BotItemAssigneeMenu {...props} candidates={useHostBots(props.bot.hostId)} />
      </dd>
    </>
  )
}

export function BotItemAssigneeMenu({
  bot,
  item,
  disabled = false,
  candidates,
  onReassign
}: {
  bot: Bot
  item: BotItem
  disabled?: boolean
  candidates?: readonly Bot[]
  onReassign?: (target: BotItemReassignChoice) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const assignee = botItemAssignee(item)
  const bots = candidates?.length ? candidates : [bot]
  const allBots = bots.some((e) => e.id === bot.id) ? bots : [bot, ...bots]
  const assignedBot =
    assignee.kind === 'bot' ? (allBots.find((e) => e.id === assignee.botId) ?? null) : null
  const you = t('bots.items.assignee.you', 'You')
  const label =
    assignee.kind === 'owner'
      ? you
      : (assignedBot?.name ??
        assignee.name ??
        t('bots.items.activity.anotherAgent', 'Another agent'))
  const avatar =
    assignee.kind === 'owner' ? (
      OWNER_GLYPH
    ) : (
      <BotAvatar bot={assignedBot ?? bot} className="size-4 shrink-0 rounded text-3xs" />
    )
  if (
    disabled ||
    !isOpenBotItemStatus(item.status) ||
    !botHostTakes(bot, BOTS_ITEM_REASSIGN_CAPABILITY)
  ) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-foreground">
        {avatar}
        <span className="min-w-0 truncate">{label}</span>
      </span>
    )
  }
  const pick = (target: BotItemReassignChoice): void => {
    setPending(true)
    const run =
      onReassign?.(target) ??
      callBotRpc(bot, 'bots.items.owner.reassign', { item: item.uid, assignee: target })
    void run
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
      .finally(() => setPending(false))
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="xs"
          disabled={pending}
          aria-label={t('bots.items.assignee.pick', 'Assignee: {{name}}', { name: label })}
          className="-ml-1.5 h-6 max-w-full gap-1.5 px-1.5 font-normal text-foreground"
        >
          {avatar}
          <span className="min-w-0 truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-[180px]">
        <DropdownMenuItem
          disabled={pending || assignee.kind === 'owner'}
          onSelect={() => pick({ kind: 'owner' })}
        >
          {OWNER_GLYPH}
          <span className="min-w-0 flex-1 truncate">{you}</span>
          {assignee.kind === 'owner' ? <Check className="size-3 shrink-0" /> : null}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {allBots.map((c) => {
          const current = assignee.kind === 'bot' && assignee.botId === c.id
          return (
            <DropdownMenuItem
              key={c.id}
              disabled={pending || current}
              onSelect={() => pick({ kind: 'bot', botId: c.id })}
            >
              <BotAvatar bot={c} className="size-4 shrink-0 rounded text-3xs" />
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              {c.paused ? (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {t('bots.items.assignee.paused', 'Paused')}
                </span>
              ) : null}
              {current ? <Check className="size-3 shrink-0" /> : null}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
