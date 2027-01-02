import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { missingText } from './bot-group-pick-copy'
import { botErrorText } from '../core/bot-presentation'
import { translate } from '@/i18n/i18n'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { callBotGroupRpc, createBotGroup } from '@/lib/bot-group-rpc'
import { useTranslate } from '@/i18n/use-translate'
import {
  groupDialogLayout,
  useBotDialogNameRef,
  type BotDialogDismissRef
} from '../create/bot-dialog-layout'
import { lazy, Suspense, useImperativeHandle, useRef, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useBots } from '@/lib/bot-catalog'
import { publishCreatedBotGroup } from '@/lib/bot-group-catalog-snapshot'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { openCreatedBotGroup } from '../create/bot-create-open'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { Bot } from '#shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { BotGroupMemberHostGroup, BotGroupMemberRow } from './BotGroupMemberRow'
import { BotGroupOtherComputersNote } from './BotGroupOtherComputersNote'
import { useBotPurposes } from '../create/use-bot-purposes'
import { BotNameSuggestion, takeSuggestionOnTab } from '../create/BotNameSuggestion'
import {
  BotPickNoMatches,
  BotPickFilter,
  BotPickRows,
  FILTER_FROM,
  filterByName
} from './BotPickList'
import { BotGroupFaceCluster } from './BotGroupFaceCluster'
import {
  blocksPick,
  groupMemberKeys,
  isRelayedWslBotHost,
  membersChangedElsewhere,
  remoteRoster,
  withUnlistedMembers
} from './bot-group-members-dialog-roster'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupMissing,
  botGroupNameSuggestion,
  botGroupPickOrder,
  botGroupUnchanged,
  mergeBotGroupPicks
} from '#shared/bots/groups/bot-group-pick'
import { useBotGroupDelete } from './use-bot-group-delete'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'

const NewBotDialog = lazy(() =>
  import('../create/NewBotDialog').then((module) => ({ default: module.NewBotDialog }))
)

function NewGroupBotButton({
  hostId,
  disabled,
  onCreated
}: {
  hostId: BotGroup['hostId']
  disabled: boolean
  onCreated: (bot: Bot) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="xs"
        variant="ghost"
        className="ml-auto mr-2"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden />
        {t('bots.section.newBot', 'New bot')}
      </Button>
      {open && (
        <Suspense fallback={null}>
          <NewBotDialog
            open
            hosts={[hostId]}
            offerHostId={hostId}
            openHomeOnCreate={false}
            returnFocusTo={trigger}
            origin={t(
              'bots.groups.newBotHint',
              'Create the bot here, then save the member list to add it to the group.'
            )}
            onOpenChange={setOpen}
            onCreated={onCreated}
          />
        </Suspense>
      )}
    </>
  )
}

export function BotGroupMembersDialog({
  dismissRef,
  group,
  availableBots,
  onClose
}: {
  dismissRef?: BotDialogDismissRef
  group?: BotGroup
  /** Scopes selectable bots to one window when creating a group inside a popped-out bot window. */
  availableBots?: readonly Bot[]
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const allListedBots = useBots()
  const listedBots = availableBots ?? allListedBots
  // A room on this computer can also hold bots on paired computers; a paired server's room holds
  // only that server's bots. A paired web window's bots all live on its one server.
  const canMix = !isPairedWebClientWindow() && (!group || group.hostId === LOCAL_EXECUTION_HOST_ID)
  // Seen from this desktop, another computer's room; a paired web window has only its server's.
  const roomElsewhere = canMix || isPairedWebClientWindow() ? undefined : group
  const fixed = useMemo(
    () => membersChangedElsewhere(roomElsewhere, listedBots),
    [roomElsewhere, listedBots]
  )
  // A remote member whose computer isn't listed now still shows: in a room here, so it can be removed.
  const allBots = useMemo(
    () =>
      canMix
        ? withUnlistedMembers(listedBots, group)
        : [...listedBots, ...fixed.flatMap(({ bot, computer }) => (computer ? [bot] : []))],
    [canMix, listedBots, group, fixed]
  )
  const manyHosts = useMemo(
    () => !isPairedWebClientWindow() && new Set(allBots.map((bot) => bot.hostId)).size > 1,
    [allBots]
  )
  const savedKeys = useMemo(
    () =>
      group ? groupMemberKeys(roomElsewhere ? { ...group, remoteMembers: undefined } : group) : [],
    [group, roomElsewhere]
  )
  const nameRef = useBotDialogNameRef(Boolean(dismissRef))
  const [name, setName] = useState(group?.name ?? '')
  // In pick order, by host-qualified key: the picture and the suggested name follow it.
  const [selected, setSelected] = useState<string[]>(savedKeys)
  // The Activity panel refreshes the group while this dialog is open. Save against the
  // new revision only after carrying our edits over to its name and members.
  const [base, setBase] = useState(group)
  if (group && base && group.revision !== base.revision) {
    const before = groupMemberKeys(base)
    setBase(group)
    setName((current) => (current === base.name ? group.name : current))
    setSelected((current) => mergeBotGroupPicks(before, savedKeys, current))
  }
  const filterRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [filterUsed, setFilterUsed] = useState(false)
  const [popped, setPopped] = useState<string | null>(null)
  const purposes = useBotPurposes()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const deleteGroup = useBotGroupDelete()
  const defaultKey =
    group?.replyMode.kind === 'bot'
      ? botRefKey({ hostId: group.hostId, id: group.replyMode.botId })
      : null
  const removedDefault = defaultKey !== null && !selected.includes(defaultKey)
  const listed = useMemo(() => new Map(allBots.map((bot) => [botRefKey(bot), bot])), [allBots])
  const defaultName = defaultKey && listed.get(defaultKey)?.name
  const order = botGroupPickOrder(savedKeys, selected, (key) => listed.has(key))
  const picked = order.flatMap((key) => listed.get(key) ?? [])
  const shownMembers = [...picked, ...fixed.map(({ bot }) => bot)]
  const refs = pickedMemberRefs(group, order, picked)
  const pickHosts = new Set(refs.map((bot) => bot.hostId))
  // Bots on several computers make a room here, which needs one of this computer's own.
  const hostedHere = group ? group.hostId === LOCAL_EXECUTION_HOST_ID : pickHosts.size > 1
  const needsLocal =
    canMix && hostedHere && order.length > 0 && !pickHosts.has(LOCAL_EXECUTION_HOST_ID)
  const suggestion = name ? null : suggestGroupName(shownMembers.map((bot) => bot.name))
  const missing = needsLocal
    ? group
      ? t('bots.groups.needsLocalBot', 'This group needs at least one bot on this computer.')
      : t('bots.groups.pickLocalBot', 'Pick a bot on this computer')
    : missingText(botGroupMissing(order.length, name, group !== undefined))
  // Editing saves only a real change: a new name, or other members or order.
  const unchanged =
    group !== undefined && botGroupUnchanged({ name: group.name, botIds: savedKeys }, name, order)
  const hasUnsavedDraft = group ? !unchanged : name.trim() !== '' || order.length > 0
  const shownBots = filterByName(allBots, query, (bot) => bot.name)
  // Keep the controls from moving mid-click after the user has interacted with search.
  const showFilter = allBots.length > FILTER_FROM || query !== '' || (!group && filterUsed)
  const noMatches = shownBots.length === 0 && query.trim() !== ''
  // Keep each row under the same parent when a computer appears or goes offline.
  const shownByHost = group ? null : Map.groupBy(shownBots, (bot) => bot.hostId)
  // The host a pick is held to: anywhere a mixed room can reach, else the first pick's computer.
  const pickHost = group?.hostId ?? picked[0]?.hostId ?? null
  const elsewhere = (bot: Bot) =>
    canMix
      ? blocksPick(bot.hostId, {
          picked: selected.includes(botRefKey(bot)),
          pickHosts,
          roomHere: group !== undefined
        })
      : pickHost !== null && bot.hostId !== pickHost
  // Held out by a paired computer's WSL host (its own or a pick's), so it has its own reason and is
  // never told it isn't paired.
  const pickOnRelayedWsl = [...pickHosts].some(isRelayedWslBotHost)
  const relayedWsl = (bot: Bot) => canMix && (isRelayedWslBotHost(bot.hostId) || pickOnRelayedWsl)
  const someElsewhere = shownBots.some((bot) => elsewhere(bot) && !relayedWsl(bot))
  const someRelayedWsl = shownBots.some((bot) => elsewhere(bot) && relayedWsl(bot))
  const pickedCount = order.length + fixed.length
  const toggle = (bot: Bot) => {
    const key = botRefKey(bot)
    const on = selected.includes(key)
    setSelected(on ? selected.filter((x) => x !== key) : [...selected, key])
    setPopped(on ? null : key)
  }
  const renderMember = (bot: Bot, hostLabel?: string) => {
    const key = botRefKey(bot)
    const unavailable = elsewhere(bot)
    const fixedMember = fixed.find((member) => botRefKey(member.bot) === key)
    return (
      <BotGroupMemberRow
        key={key}
        bot={bot}
        purpose={purposes.get(key) ?? null}
        on={fixedMember !== undefined || (!unavailable && selected.includes(key))}
        pop={!unavailable && popped === key}
        disabled={saving || unavailable}
        describedBy={
          !unavailable
            ? undefined
            : relayedWsl(bot)
              ? 'bot-group-relayed-wsl'
              : 'bot-group-same-computer'
        }
        showHost={group !== undefined && manyHosts}
        hostLabel={hostLabel}
        computer={fixedMember?.computer}
        compact={!group}
        onToggle={() => toggle(bot)}
      />
    )
  }
  const save = async () => {
    if (saving || missing || unchanged) {
      return
    }
    setSaving(true)
    try {
      // A group whose bots share a computer lives there; one spanning computers lives here.
      const spans = pickHosts.size > 1 || (group?.remoteMembers?.length ?? 0) > 0
      const host = group ?? (spans ? { hostId: LOCAL_EXECUTION_HOST_ID } : picked[0])
      const local = refs.filter((bot) => bot.hostId === host.hostId)
      const remoteBots =
        canMix && host.hostId === LOCAL_EXECUTION_HOST_ID
          ? remoteRoster(order, allBots, group)
          : undefined
      const roster = {
        name: name.trim(),
        botIds: local.map((bot) => bot.id),
        // Sent only where a room spans computers, so a same-computer room's call is as before.
        ...(spans && remoteBots ? { remoteBots } : {})
      }
      const saved = group
        ? (
            await callBotGroupRpc(host, 'bots.groups.update', {
              groupId: group.id,
              revision: group.revision,
              ...roster
            })
          ).group
        : await createBotGroup(host, roster)
      await refreshBotHostGroups(host.hostId).catch(console.error)
      onClose()
      if (!group) {
        publishCreatedBotGroup(saved)
        openCreatedBotGroup(saved)
      }
    } catch (error) {
      setError(botErrorText(error))
      setSaving(false)
    }
  }
  const actions = (
    <>
      <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
        {t('bots.groups.cancel', 'Cancel')}
      </Button>
      <Button
        size="sm"
        onClick={() => void save()}
        disabled={saving || missing !== null || unchanged}
      >
        {saving
          ? t('bots.groups.saving', 'Saving…')
          : group
            ? t('bots.groups.save', 'Save')
            : t('bots.groups.create', 'Create')}
      </Button>
    </>
  )
  const dismiss = (): void => {
    if (!saving) {
      onClose()
    }
  }
  useImperativeHandle(dismissRef, () => ({ dismiss, hasUnsavedDraft }))
  const body = (
    <>
      <DialogHeader className={group ? undefined : 'shrink-0 text-left'}>
        <DialogTitle size={group ? 'default' : 'compact'} className={group ? undefined : 'mr-6'}>
          {group
            ? t('bots.groups.manageMembers', 'Manage members')
            : t('bots.groups.newGroup', 'New group')}
        </DialogTitle>
        {group ? (
          <DialogDescription>
            {t('bots.groups.dialogDescription', 'Bots in a group share one room.')}
          </DialogDescription>
        ) : null}
      </DialogHeader>
      {group ? (
        <div className="flex h-32 items-center justify-center">
          <BotGroupFaceCluster members={shownMembers} />
        </div>
      ) : null}
      <div className={group ? undefined : '-mb-2.5 shrink-0'}>
        <div className={group ? undefined : 'flex items-center gap-2'}>
          {!group ? (
            <div className="grid size-9.5 shrink-0 place-items-center rounded-md border border-input bg-input/30">
              <BotGroupFaceCluster members={picked} compact />
            </div>
          ) : null}
          <Label htmlFor="bot-group-name" className="sr-only">
            {t('bots.groups.name', 'Name')}
          </Label>
          <Input
            id="bot-group-name"
            variant={group ? 'heading' : 'name'}
            ref={nameRef}
            data-bot-dialog-name=""
            autoFocus={!dismissRef && !group}
            autoComplete="off"
            spellCheck={false}
            value={name}
            maxLength={BOT_GROUP_NAME_MAX_LENGTH}
            placeholder={t('bots.groups.namePlaceholder', 'Name your group')}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (!takeSuggestionOnTab(event, suggestion, setName) && event.key === 'Enter') {
                void save()
              }
            }}
          />
        </div>
        <BotNameSuggestion suggestion={suggestion} onTake={setName} compact={!group} />
      </div>
      {/* Size the picker in the dialog grid so a wrapped error still leaves room to scroll it. */}
      <div className={group ? undefined : 'contents'}>
        <div className={group ? undefined : '-mb-2 grid gap-1.5'}>
          <div
            className={
              group
                ? 'mb-2 flex items-center justify-between'
                : 'flex items-center justify-between gap-2'
            }
          >
            <Label id="bot-group-members">{t('bots.groups.members', 'Members')}</Label>
            {group && (
              <NewGroupBotButton
                hostId={group.hostId}
                disabled={saving}
                onCreated={(bot) => {
                  setQuery('')
                  toggle(bot)
                }}
              />
            )}
            <span className="text-xs text-muted-foreground tabular-nums">
              {pickedCount > 0
                ? t('bots.groups.picked', '{{count}} picked', { count: pickedCount })
                : null}
            </span>
          </div>
          {showFilter ? (
            <BotPickFilter
              inputRef={filterRef}
              value={query}
              onChange={setQuery}
              onFocus={group ? undefined : () => setFilterUsed(true)}
              compact={!group}
            />
          ) : null}
        </div>
        <BotPickRows role="group" labelledBy="bot-group-members" compact={!group}>
          {showFilter && noMatches ? (
            <BotPickNoMatches filterRef={filterRef} onChange={setQuery} />
          ) : null}
          {shownByHost
            ? [...shownByHost].map(([hostId, bots]) => (
                <BotGroupMemberHostGroup
                  key={hostId}
                  hostId={hostId}
                  showLabel={manyHosts}
                  renderMembers={(hostLabel) => bots.map((bot) => renderMember(bot, hostLabel))}
                />
              ))
            : shownBots.map((bot) => renderMember(bot))}
        </BotPickRows>
        {someElsewhere && canMix ? (
          <p id="bot-group-same-computer" className="mt-2 text-xs text-muted-foreground">
            {t(
              'bots.groups.pairedComputersOnly',
              'Groups can add bots only from paired computers.'
            )}
          </p>
        ) : null}
        {someElsewhere && !canMix ? (
          <BotGroupOtherComputersNote id="bot-group-same-computer" group={group} />
        ) : null}
        {someRelayedWsl ? (
          <p id="bot-group-relayed-wsl" className="mt-2 text-xs text-muted-foreground">
            {t(
              'bots.groups.relayedWslUnsupported',
              "Bots on another computer's WSL host can only be in a group with bots on that same host."
            )}
          </p>
        ) : null}
      </div>
      {removedDefault ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'bots.groups.removingDefault',
            'Removing {{name}} changes Replies to Only when mentioned.',
            { name: defaultName }
          )}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <DialogFooter
        className={group ? 'items-center' : 'shrink-0 flex-row flex-wrap items-center justify-end'}
      >
        {group ? (
          <Button
            variant="ghost-destructive"
            size="sm"
            className="mr-auto"
            disabled={saving}
            onClick={() =>
              void deleteGroup(group).then((deleted) => {
                if (deleted) {
                  onClose()
                }
              })
            }
          >
            {t('bots.groups.deleteGroup', 'Delete group')}
          </Button>
        ) : null}
        {missing ? <span className="mr-auto text-xs text-muted-foreground">{missing}</span> : null}
        {group ? (
          actions
        ) : (
          <div className="ml-auto flex max-w-full items-center gap-2">{actions}</div>
        )}
      </DialogFooter>
    </>
  )
  if (dismissRef) {
    return body
  }
  return (
    <Dialog open onOpenChange={(open) => !open && dismiss()}>
      <DialogContent
        {...groupDialogLayout(Boolean(group))}
        onInteractOutside={preventOutsideDismissWhenDirty(() => hasUnsavedDraft)}
      >
        {body}
      </DialogContent>
    </Dialog>
  )
}

/** A group update may precede its catalog rows. Count the same members we will save. */
function pickedMemberRefs(
  group: BotGroup | undefined,
  order: readonly string[],
  picked: Bot[]
): BotRef[] {
  if (!group || picked.length === order.length) {
    return picked
  }
  const known = new Map<string, BotRef>(picked.map((bot) => [botRefKey(bot), bot]))
  for (const { botId } of group.members) {
    const member = { hostId: group.hostId, id: botId }
    known.set(botRefKey(member), member)
  }
  return order.flatMap((key) => known.get(key) ?? [])
}

/** The shared suggestion, in this client's words. */
export function suggestGroupName(names: readonly string[]): string | null {
  const suggestion = botGroupNameSuggestion(names)
  if (!suggestion) {
    return null
  }
  const text =
    suggestion.key === 'suggestTwo'
      ? translate('bots.groups.suggestTwo', '{{a}} & {{b}}', suggestion.values)
      : suggestion.key === 'suggestThree'
        ? translate('bots.groups.suggestThree', '{{a}}, {{b}} & {{c}}', suggestion.values)
        : translate('bots.groups.suggestMore', '{{a}}, {{b}} & {{count}} more', suggestion.values)
  return sliceAtCodeUnitLimit(text, BOT_GROUP_NAME_MAX_LENGTH)
}
