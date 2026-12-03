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
import { botInitial } from '../../../../../shared/bots/bot-avatar-fallback'
import {
  botItemAssignee,
  isOpenBotItemStatus,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import { BotAvatar, BotAvatarTile } from '../BotAvatar'
import { botHostTakes } from '../bot-host-capability'
import { botErrorMessage } from '../bot-presentation'
import { rereadBotItemView } from './use-bot-item-view'

/** Same-host bots provided once by BotItemBody so event cards resolve reassigned bot names without per-row store subscriptions. */
export const BotItemHostBotsContext = createContext<readonly Bot[]>([])

/** Resolve same-host bots and the item's live owning bot for an open item view. */
export function useBotItemHostOwnership(
  bot: Bot,
  ownerBotId: string
): { hostBots: readonly Bot[]; owningBot: Bot } {
  const hostBots = useHostBots(bot.hostId)
  return { hostBots, owningBot: hostBots.find((entry) => entry.id === ownerBotId) ?? bot }
}

/** Follow the new owning bot's notices if an item is reassigned while its view stays open. */
export function useFollowReassignedItem(
  bot: Pick<Bot, 'hostId' | 'id'>,
  ownerBotId: string | undefined,
  uid: string
): void {
  const { hostId, id } = bot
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

function OwnerGlyph(): React.JSX.Element {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center rounded border border-border bg-muted text-muted-foreground">
      <UserRound className="size-2.5" aria-hidden />
    </span>
  )
}

export function BotItemAssigneeRow({
  bot,
  item,
  disabled = false
}: {
  bot: Bot
  item: BotItem
  disabled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hostBots = useHostBots(bot.hostId)
  return (
    <>
      <dt className="leading-6 text-muted-foreground">
        {t('bots.items.field.assignee', 'Assignee')}
      </dt>
      <dd className="flex h-6 min-w-0 items-center">
        <BotItemAssigneeMenu bot={bot} item={item} disabled={disabled} candidates={hostBots} />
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
  const allBots = bots.some((entry) => entry.id === bot.id) ? bots : [bot, ...bots]
  const assignedBot =
    assignee.kind === 'bot' ? (allBots.find((entry) => entry.id === assignee.botId) ?? null) : null
  const you = t('bots.items.assignee.you', 'You')
  const label =
    assignee.kind === 'owner'
      ? you
      : (assignedBot?.name ??
        assignee.name ??
        t('bots.items.activity.anotherAgent', 'Another agent'))
  const avatar =
    assignee.kind === 'owner' ? (
      <OwnerGlyph />
    ) : assignedBot ? (
      <BotAvatar bot={assignedBot} className="size-4 shrink-0 rounded text-3xs" />
    ) : (
      <BotAvatarTile
        src={null}
        fallback={botInitial(label)}
        className="size-4 shrink-0 rounded text-3xs"
      />
    )
  const canPick =
    !disabled &&
    isOpenBotItemStatus(item.status) &&
    botHostTakes(bot, BOTS_ITEM_REASSIGN_CAPABILITY)
  if (!canPick) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-foreground">
        {avatar}
        <span className="min-w-0 truncate">{label}</span>
      </span>
    )
  }
  const pick = (target: BotItemReassignChoice, targetName: string): void => {
    setPending(true)
    const run = onReassign
      ? onReassign(target)
      : callBotRpc(bot, 'bots.items.owner.reassign', { item: item.uid, assignee: target }).then(
          () => {
            if (target.kind === 'bot' && target.botId !== item.owner.botId) {
              toast(
                t('bots.items.assignee.reassigned', 'Reassigned to {{name}}', { name: targetName })
              )
            }
          }
        )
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
          onSelect={() => pick({ kind: 'owner' }, you)}
        >
          <OwnerGlyph />
          <span className="min-w-0 flex-1 truncate">{you}</span>
          {assignee.kind === 'owner' ? <Check className="size-3 shrink-0" /> : null}
        </DropdownMenuItem>
        {allBots.length > 0 ? <DropdownMenuSeparator /> : null}
        {allBots.map((candidate) => {
          const current = assignee.kind === 'bot' && assignee.botId === candidate.id
          return (
            <DropdownMenuItem
              key={candidate.id}
              disabled={pending || current}
              onSelect={() => pick({ kind: 'bot', botId: candidate.id }, candidate.name)}
            >
              <BotAvatar bot={candidate} className="size-4 shrink-0 rounded text-3xs" />
              <span className="min-w-0 flex-1 truncate">{candidate.name}</span>
              {candidate.paused ? (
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
