import { createContext, useEffect, useState, useSyncExternalStore } from 'react'
import { Check, ChevronDown, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { readHostBots, subscribeToBotChanges, useBots, useHostBots } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '../../../../../shared/bot-types'
import { botChangeConcerns } from '../../../../../shared/bots/bot-change-scope'
import {
  BOTS_ITEM_OWNER_ADD_CAPABILITY,
  BOTS_ITEM_REASSIGN_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import {
  botItemAssignee,
  isOpenBotItemStatus,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import { BotAvatar } from '../BotAvatar'
import { botHostTakes } from '../bot-host-capability'
import { botErrorMessage } from '../bot-presentation'
import { useBotHostLabels } from '../use-bot-host-label'
import { BotItemCrossHostMoveDialog } from './BotItemCrossHostMoveDialog'
import { useBotItemOffline } from './bot-item-offline-context'
import { rereadBotItemView } from './use-bot-item-view'

type HostIndex = { byId: Map<string, Bot>; names: Map<string, string> }
type Choice = { kind: 'bot'; botId: string } | { kind: 'owner' }
const hostIndexCache = new WeakMap<readonly Bot[], HostIndex>()
const VIEW_KINDS = ['items', 'workers', 'automations'] as const
function hostIndex(hostId: Bot['hostId']): HostIndex {
  const bots = readHostBots(hostId)
  let idx = hostIndexCache.get(bots)
  if (!idx) {
    idx = {
      byId: new Map(bots.map((e) => [e.id, e])),
      names: new Map(bots.map((e) => [e.id, e.name]))
    }
    hostIndexCache.set(bots, idx)
  }
  return idx
}
export const BotItemBotNamesContext = createContext<ReadonlyMap<string, string>>(new Map())
export function useBotItemHostOwnership(viewBot: Bot, ownerBotId: string) {
  const { hostId, id } = viewBot
  const owner = () =>
    ownerBotId === id ? viewBot : (hostIndex(hostId).byId.get(ownerBotId) ?? viewBot)
  const names = () => hostIndex(hostId).names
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
    const onChange = (_h: unknown, s: Parameters<typeof botChangeConcerns>[0]) => {
      const onlyItems = s?.kinds?.length === 1 && s.kinds[0] === 'items'
      const named = onlyItems ? s.itemUids?.[ownerBotId] : null
      if (
        !botChangeConcerns(s, { botId: id, kinds: VIEW_KINDS }) &&
        (!named || named.includes(uid))
      ) {
        rereadBotItemView({ hostId, id }, uid)
      }
    }
    return onBotsChanged(onChange, hostId, { botId: ownerBotId, kinds: VIEW_KINDS })
  }, [hostId, id, ownerBotId, uid])
}
export function botItemOwnerAssigneeLabel(bot: Pick<Bot, 'shareViewer'>, t: Translate): string {
  return bot.shareViewer
    ? (bot.shareViewer.ownerName ?? t('bots.items.filter.owner', 'Owner'))
    : t('bots.items.assignee.you', 'You')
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
  onCrossHostPick: (targetBot: Bot, hostLabel: string) => void
}) {
  const t = useTranslate()
  const listed = useHostBots(p.bot.hostId)
  const allBots = useBots()
  const remoteBots = allBots.filter(
    (candidate) =>
      candidate.hostId !== p.bot.hostId && botHostTakes(candidate, BOTS_ITEM_OWNER_ADD_CAPABILITY)
  )
  const hostLabels = useBotHostLabels(remoteBots.map((candidate) => candidate.hostId))
  const all = listed.some((e) => e.id === p.bot.id) ? listed : [p.bot, ...listed]
  const isOwner = p.assignee.kind === 'owner'
  const paused = t('bots.items.assignee.paused', 'Paused')
  const check = <Check className="size-3 shrink-0" />
  const pickOwner = () => p.onPick({ kind: 'owner' })
  return (
    <>
      <DropdownMenuItem disabled={p.pending || isOwner} onSelect={pickOwner}>
        {OWNER_GLYPH}
        <span className="min-w-0 flex-1 truncate">{botItemOwnerAssigneeLabel(p.bot, t)}</span>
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
      {remoteBots.length > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
            {t('botTasks.move.otherMachines', 'Move to another machine')}
          </DropdownMenuLabel>
          {remoteBots.map((c) => {
            const hostLabel = hostLabels.get(c.hostId) ?? t('bots.items.remoteHost', 'Remote')
            return (
              <DropdownMenuItem
                key={`${c.hostId}\0${c.id}`}
                disabled={p.pending}
                onSelect={() => p.onCrossHostPick(c, hostLabel)}
              >
                <BotAvatar bot={c} className="size-4 shrink-0 rounded text-3xs" />
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                  {hostLabel}
                </span>
              </DropdownMenuItem>
            )
          })}
        </>
      ) : null}
    </>
  )
}
export function BotItemAssigneeRow(p: { bot: Bot; item: BotItem; disabled?: boolean }) {
  const { bot, item, disabled = false } = p
  const t = useTranslate()
  const offline = useBotItemOffline()
  const [pending, setPending] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [moveTarget, setMoveTarget] = useState<{ bot: Bot; hostLabel: string } | null>(null)
  const hostLabels = useBotHostLabels([bot.hostId])
  const sourceHostLabel = hostLabels.get(bot.hostId) ?? t('bots.items.thisComputer', 'This Mac')
  if (offline && menuOpen) {
    setMenuOpen(false)
  }
  const assignee = botItemAssignee(item)
  const label =
    assignee.kind === 'owner'
      ? botItemOwnerAssigneeLabel(bot, t)
      : ((assignee.botId === bot.id ? bot.name : assignee.name) ??
        t('bots.items.activity.anotherAgent', 'Another agent'))
  const editable =
    !disabled &&
    isOpenBotItemStatus(item.status) &&
    botHostTakes(bot, BOTS_ITEM_REASSIGN_CAPABILITY)
  const pick = (choice: Choice): void => {
    if (offline) {
      return
    }
    setPending(true)
    void callBotRpc(bot, 'bots.items.owner.reassign', {
      botId: bot.id,
      item: item.uid,
      assignee: choice
    })
      .catch((e: unknown) => toast.error(botErrorMessage(e)))
      .finally(() => setPending(false))
  }
  const avatar = <BotAvatar bot={bot} className="size-4 shrink-0 rounded text-3xs" />
  const row = (
    <>
      {assignee.kind === 'owner' ? OWNER_GLYPH : avatar}
      <span className="min-w-0 truncate">{label}</span>
    </>
  )
  const aria = t('bots.items.assignee.pick', 'Assignee: {{name}}', { name: label })
  const menu = menuOpen && (
    <AssigneeOptions
      bot={bot}
      assignee={assignee}
      pending={pending || offline}
      onPick={pick}
      onCrossHostPick={(targetBot, hostLabel) => {
        setMenuOpen(false)
        setMoveTarget({ bot: targetBot, hostLabel })
      }}
    />
  )
  return (
    <>
      <dt className="leading-6 text-muted-foreground">
        {t('bots.items.field.assignee', 'Assignee')}
      </dt>
      <dd className="flex h-6 min-w-0 items-center">
        {editable ? (
          <DropdownMenu
            open={!offline && menuOpen}
            onOpenChange={(next) => setMenuOpen(!offline && next)}
          >
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                disabled={pending || offline}
                aria-label={aria}
                className="-ml-1.5 max-w-full"
              >
                {row}
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-[200px]">
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">{row}</span>
        )}
        <BotItemCrossHostMoveDialog
          open={moveTarget !== null}
          onOpenChange={(open) => {
            if (!open) {
              setMoveTarget(null)
            }
          }}
          sourceBot={bot}
          sourceHostLabel={sourceHostLabel}
          targetBot={moveTarget?.bot ?? null}
          targetHostLabel={moveTarget?.hostLabel ?? ''}
          item={item}
        />
      </dd>
    </>
  )
}
