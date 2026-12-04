// Assignee selector for a bot item: lets the owner hand an open item to another long-lived bot
// on the same host (waking it) or to themselves ("You", no wake). Never lists workers.
import { createContext, useEffect, useState, useSyncExternalStore } from 'react'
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
import { readHostBots, subscribeToBotChanges, useHostBots } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../../shared/bot-types'
import { botChangeConcerns } from '../../../../../shared/bots/bot-change-scope'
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

type BotNames = ReadonlyMap<string, string>
type Choice = { kind: 'bot'; botId: string } | { kind: 'owner' }
const hostNames = new Map<string, { bots: readonly Bot[]; names: BotNames }>()
const VIEW_KINDS = ['items', 'workers', 'automations'] as const
function readHostBotNames(hostId: Bot['hostId']): BotNames {
  const bots = readHostBots(hostId)
  const p = hostNames.get(hostId)
  if (p?.bots === bots) {
    return p.names
  }
  const same = p && p.names.size === bots.length && bots.every((e) => p.names.get(e.id) === e.name)
  const names: BotNames = same ? p.names : new Map(bots.map((e) => [e.id, e.name]))
  hostNames.set(hostId, { bots, names })
  return names
}
export const BotItemBotNamesContext = createContext<BotNames>(new Map())
export function useBotItemHostOwnership(viewBot: Bot, ownerBotId: string) {
  const { hostId, id } = viewBot
  const owner = () =>
    ownerBotId === id ? viewBot : (readHostBots(hostId).find((e) => e.id === ownerBotId) ?? viewBot)
  const names = () => readHostBotNames(hostId)
  return {
    owningBot: useSyncExternalStore(subscribeToBotChanges, owner, owner),
    botNames: useSyncExternalStore(subscribeToBotChanges, names, names)
  }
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
    return onBotsChanged(
      (_h, s) => {
        if (!botChangeConcerns(s, { botId: id, kinds: VIEW_KINDS })) {
          rereadBotItemView({ hostId, id }, uid)
        }
      },
      hostId,
      { botId: ownerBotId, kinds: VIEW_KINDS }
    )
  }, [hostId, id, ownerBotId, uid])
}
const OWNER_GLYPH = (
  <span className="flex size-4 shrink-0 items-center justify-center rounded border border-border bg-muted text-muted-foreground">
    <UserRound className="size-2.5" aria-hidden />
  </span>
)
function AssigneeOptions(p: {
  bot: Bot
  assignee: ReturnType<typeof botItemAssignee>
  pending: boolean
  onPick: (t: Choice) => void
}) {
  const t = useTranslate()
  const listed = useHostBots(p.bot.hostId)
  const all = listed.some((e) => e.id === p.bot.id) ? listed : [p.bot, ...listed]
  const isOwner = p.assignee.kind === 'owner'
  const paused = t('bots.items.assignee.paused', 'Paused')
  const check = <Check className="size-3 shrink-0" />
  const pickOwner = () => p.onPick({ kind: 'owner' })
  return (
    <>
      <DropdownMenuItem disabled={p.pending || isOwner} onSelect={pickOwner}>
        {OWNER_GLYPH}
        <span className="min-w-0 flex-1 truncate">{t('bots.items.assignee.you', 'You')}</span>
        {isOwner && check}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {all.map((c) => {
        const cur = p.assignee.kind === 'bot' && p.assignee.botId === c.id
        const onSelect = () => p.onPick({ kind: 'bot', botId: c.id })
        return (
          <DropdownMenuItem key={c.id} disabled={p.pending || cur} onSelect={onSelect}>
            <BotAvatar bot={c} className="size-4 shrink-0 rounded text-3xs" />
            <span className="min-w-0 flex-1 truncate">{c.name}</span>
            {c.paused && <span className="shrink-0 text-2xs text-muted-foreground">{paused}</span>}
            {cur && check}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}
export function BotItemAssigneeRow(p: { bot: Bot; item: BotItem; disabled?: boolean }) {
  const { bot, item, disabled = false } = p
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const assignee = botItemAssignee(item)
  const other = t('bots.items.activity.anotherAgent', 'Another agent')
  const label =
    assignee.kind === 'owner'
      ? t('bots.items.assignee.you', 'You')
      : ((assignee.botId === bot.id ? bot.name : assignee.name) ?? other)
  const editable =
    !disabled &&
    isOpenBotItemStatus(item.status) &&
    botHostTakes(bot, BOTS_ITEM_REASSIGN_CAPABILITY)
  const pick = (choice: Choice): void => {
    setPending(true)
    void callBotRpc(bot, 'bots.items.owner.reassign', { item: item.uid, assignee: choice })
      .catch((e: unknown) => toast.error(botErrorMessage(e)))
      .finally(() => setPending(false))
  }
  const row = (
    <>
      {assignee.kind === 'owner' ? (
        OWNER_GLYPH
      ) : (
        <BotAvatar bot={bot} className="size-4 shrink-0 rounded text-3xs" />
      )}
      <span className="min-w-0 truncate">{label}</span>
    </>
  )
  const aria = t('bots.items.assignee.pick', 'Assignee: {{name}}', { name: label })
  const menu = menuOpen && (
    <AssigneeOptions bot={bot} assignee={assignee} pending={pending} onPick={pick} />
  )
  return (
    <>
      <dt className="leading-6 text-muted-foreground">
        {t('bots.items.field.assignee', 'Assignee')}
      </dt>
      <dd className="flex h-6 min-w-0 items-center">
        {editable ? (
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                disabled={pending}
                aria-label={aria}
                className="-ml-1.5 max-w-full"
              >
                {row}
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-[180px]">
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">{row}</span>
        )}
      </dd>
    </>
  )
}
