import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { createContext, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Check, ChevronDown, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { readHostBots, subscribeToBotChanges, useHostBots } from '@/lib/bot-catalog'
import { callBotRpc } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { Bot } from '#shared/bot-types'
import { botChangeConcerns } from '#shared/bots/core/bot-change-scope'
import { BOTS_ITEM_REASSIGN_CAPABILITY } from '#shared/bot-runtime-capabilities'
import {
  BOT_ITEM_LIMITS,
  botItemAssignee,
  formatBotItemNumber,
  isOpenBotItemStatus,
  type BotItem
} from '#shared/bots/items/bot-items'
import { BotAvatar } from '../avatars/BotAvatar'
import { botHostTakes } from '../hosts/bot-host-capability'
import { botErrorMessage } from '../core/bot-presentation'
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
  onPick: (choice: Choice, noteFor?: string) => void
}) {
  const t = useTranslate()
  const [includeNote, setIncludeNote] = useState(false)
  const listed = useHostBots(p.bot.hostId)
  const all = listed.some((e) => e.id === p.bot.id) ? listed : [p.bot, ...listed]
  const isOwner = p.assignee.kind === 'owner'
  const paused = t('bots.items.assignee.paused', 'Paused')
  const check = <Check className="size-3 shrink-0" />
  const owner = botItemOwnerAssigneeLabel(p.bot, t)
  const pickOwner = () => p.onPick({ kind: 'owner' }, includeNote ? owner : undefined)
  return (
    <>
      <DropdownMenuItem disabled={p.pending || isOwner} onSelect={pickOwner}>
        {OWNER_GLYPH}
        <span className="min-w-0 flex-1 truncate">{owner}</span>
        {isOwner && check}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {all.map((c) => {
        const cur = p.assignee.kind === 'bot' && p.assignee.botId === c.id
        const onSelect = () =>
          p.onPick({ kind: 'bot', botId: c.id }, includeNote ? c.name : undefined)
        return (
          <DropdownMenuItem key={c.id} disabled={p.pending || cur} onSelect={onSelect}>
            <BotAvatar bot={c} className="size-4 shrink-0 rounded text-3xs" />
            <span className="min-w-0 flex-1 truncate">{c.name}</span>
            {c.paused && <span className="shrink-0 text-2xs text-muted-foreground">{paused}</span>}
            {cur && check}
          </DropdownMenuItem>
        )
      })}
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={includeNote}
        onCheckedChange={setIncludeNote}
        onSelect={(event) => event.preventDefault()}
      >
        {t('bots.items.assignee.withNote', 'Include a handoff note')}
      </DropdownMenuCheckboxItem>
    </>
  )
}
type AssigneeRowProps = { bot: Bot; item: BotItem; disabled?: boolean }

export function BotItemAssigneeRow(props: AssigneeRowProps) {
  const { bot, item } = props
  return <AssigneeRow key={`${bot.hostId}\0${bot.id}\0${item.uid}`} {...props} />
}

function AssigneeRow(p: AssigneeRowProps) {
  const { bot, item, disabled = false } = p
  const t = useTranslate()
  const offline = useBotItemOffline()
  const trigger = useRef<HTMLButtonElement>(null)
  const [pending, setPending] = useState(false)
  const [handoff, setHandoff] = useState<{ choice: Choice; name: string } | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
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
    botMemberReason(bot) === null &&
    isOpenBotItemStatus(item.status) &&
    botHostTakes(bot, BOTS_ITEM_REASSIGN_CAPABILITY)
  const reassign = async (choice: Choice, note?: string): Promise<void> => {
    if (offline || pending || !editable) {
      return
    }
    setPending(true)
    await callBotRpc(bot, 'bots.items.owner.reassign', {
      botId: bot.id,
      item: item.uid,
      assignee: choice,
      ...(note ? { note } : {})
    }).finally(() => setPending(false))
    setHandoff(null)
  }
  const avatar = <BotAvatar bot={bot} className="size-4 shrink-0 rounded text-3xs" />
  const row = (
    <>
      {assignee.kind === 'owner' ? OWNER_GLYPH : avatar}
      <span className="min-w-0 truncate">{label}</span>
    </>
  )
  const aria = t('bots.items.assignee.pick', 'Assignee: {{name}}', { name: label })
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
                ref={trigger}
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
            <DropdownMenuContent
              align="start"
              className="min-w-[180px]"
              onCloseAutoFocus={(event) => {
                if (handoff) {
                  event.preventDefault()
                }
              }}
            >
              {menuOpen && (
                <AssigneeOptions
                  bot={bot}
                  assignee={assignee}
                  pending={pending || offline}
                  onPick={(choice, name) => {
                    if (name !== undefined) {
                      setHandoff({ choice, name })
                    } else {
                      void reassign(choice).catch((e: unknown) => toast.error(botErrorMessage(e)))
                    }
                  }}
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-foreground">{row}</span>
        )}
        {editable && handoff && (
          <HandoffDialog
            item={item}
            name={handoff.name}
            pending={pending}
            onCloseAutoFocus={() => trigger.current?.focus({ preventScroll: true })}
            onClose={() => setHandoff(null)}
            onSubmit={(note) => reassign(handoff.choice, note)}
          />
        )}
      </dd>
    </>
  )
}

function HandoffDialog(p: {
  item: BotItem
  name: string
  pending: boolean
  onCloseAutoFocus: () => void
  onClose: () => void
  onSubmit: (note: string) => Promise<void>
}) {
  const t = useTranslate()
  const offline = useBotItemOffline()
  const noteId = useId()
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const assignee = botItemAssignee(p.item)
  const assigneeId = assignee.kind === 'bot' ? assignee.botId : null
  const [originalAssigneeId] = useState(assigneeId)
  const changed = originalAssigneeId !== assigneeId
  const message = changed
    ? t(
        'bots.items.assignee.changed',
        'The assignee changed. Copy your note, then close this dialog and choose an assignee again.'
      )
    : error
  const submit = (): void => {
    setError(null)
    void p.onSubmit(note.trim()).catch((e: unknown) => setError(botErrorMessage(e)))
  }
  return (
    <Dialog open onOpenChange={(open) => !open && p.onClose()}>
      <DialogContent
        size="confirm"
        scrollable
        busy={p.pending}
        onCloseAutoFocus={p.onCloseAutoFocus}
        onInteractOutside={preventOutsideDismissWhenDirty(() => Boolean(note.trim()))}
      >
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {t('bots.items.assignee.pick', 'Assignee: {{name}}', { name: p.name })}
          </DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {formatBotItemNumber(p.item.number)} {p.item.title}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label variant="dialog-field" htmlFor={noteId}>
            {t('bots.items.assignee.note', 'Handoff note (optional)')}
          </Label>
          <Textarea
            id={noteId}
            autoFocus
            rows={3}
            disabled={p.pending}
            maxLength={BOT_ITEM_LIMITS.text}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {offline ? (
          <DialogError>{t('bots.offline', 'Offline')}</DialogError>
        ) : (
          message && <DialogError>{message}</DialogError>
        )}
        <DialogFooter
          start={
            p.pending && (
              <DelayedLoadingStatus label={t('bots.items.assignee.saving', 'Reassigning…')} />
            )
          }
        >
          <DialogCancel variant="ghost" />
          <Button size="sm" disabled={offline || p.pending || changed} onClick={submit}>
            {t('bots.items.assignee.reassign', 'Reassign')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
