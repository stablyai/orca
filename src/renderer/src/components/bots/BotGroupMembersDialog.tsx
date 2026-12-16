import { botErrorText } from './bot-presentation'
import { translate } from '@/i18n/i18n'
import { botRefKey } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { useTranslate } from '@/i18n/use-translate'
import { useMemo, useState } from 'react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useBots } from '@/lib/bot-catalog'
import { refreshBotGroups } from '@/lib/bot-group-list'
import { openCreatedBotGroup } from './bot-create-open'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { BotGroupMemberHostGroup, BotGroupMemberRow } from './BotGroupMemberRow'
import { useBotPurposes } from './use-bot-purposes'
import { BotNameSuggestion, takeSuggestionOnTab } from './BotNameSuggestion'
import { BotPickFilter, BotPickRows, FILTER_FROM, filterByName } from './BotPickList'
import { BotGroupFaceCluster } from './BotGroupFaceCluster'
import {
  groupMemberKeys,
  mixable,
  remoteRoster,
  withUnlistedMembers
} from './bot-group-members-dialog-roster'
import {
  BOT_GROUP_NAME_MAX_LENGTH,
  botGroupMissing,
  botGroupNameSuggestion,
  botGroupPickOrder,
  botGroupUnchanged
} from '../../../../shared/bots/bot-group-pick'
import { useBotGroupDelete } from './use-bot-group-delete'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'

export function BotGroupMembersDialog({
  group,
  availableBots,
  onClose
}: {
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
  // In a room here, a remote member whose computer isn't listed now still shows, so it can be
  // removed. Elsewhere (another computer's room, a paired web window) the remote roster isn't shown.
  const allBots = useMemo(
    () => (canMix ? withUnlistedMembers(listedBots, group) : listedBots),
    [canMix, listedBots, group]
  )
  const manyHosts = useMemo(
    () => !isPairedWebClientWindow() && new Set(allBots.map((bot) => bot.hostId)).size > 1,
    [allBots]
  )
  const savedKeys = useMemo(() => (group ? groupMemberKeys(group) : []), [group])
  const [name, setName] = useState(group?.name ?? '')
  // In pick order, by host-qualified key: the picture and the suggested name follow it.
  const [selected, setSelected] = useState<string[]>(savedKeys)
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
  const defaultName = allBots.find((bot) => botRefKey(bot) === defaultKey)?.name
  const order = botGroupPickOrder(savedKeys, selected)
  const picked = order.flatMap((key) => allBots.find((bot) => botRefKey(bot) === key) ?? [])
  const pickHosts = new Set(picked.map((bot) => bot.hostId))
  // Bots on several computers make a room here, which needs one of this computer's own.
  const hostedHere = group ? group.hostId === LOCAL_EXECUTION_HOST_ID : pickHosts.size > 1
  const needsLocal =
    canMix && hostedHere && order.length > 0 && !pickHosts.has(LOCAL_EXECUTION_HOST_ID)
  const suggestion = name ? null : suggestGroupName(picked.map((bot) => bot.name))
  const missing = needsLocal
    ? group
      ? t('bots.groups.needsLocalBot', 'This group needs at least one bot on this computer.')
      : t('bots.groups.pickLocalBot', 'Pick a bot on this computer')
    : missingText(botGroupMissing(order.length, name, group !== undefined))
  // Editing saves only a real change: a new name, or other members or order.
  const unchanged =
    group !== undefined && botGroupUnchanged({ name: group.name, botIds: savedKeys }, name, order)
  const shownBots = filterByName(allBots, query, (bot) => bot.name)
  // Keep the controls from moving mid-click after the user has interacted with search.
  const showFilter = allBots.length > FILTER_FROM || query !== '' || filterUsed
  const noMatches = shownBots.length === 0 && query.trim() !== ''
  // Keep each row under the same parent when a computer appears or goes offline.
  const shownByHost = Map.groupBy(shownBots, (bot) => bot.hostId)
  // The host a pick is held to: anywhere a mixed room can reach, else the first pick's computer.
  const pickHost = group?.hostId ?? picked[0]?.hostId ?? null
  const elsewhere = (bot: Bot) =>
    canMix ? !mixable(bot.hostId) : pickHost !== null && bot.hostId !== pickHost
  const someElsewhere = shownBots.some(elsewhere)
  const toggle = (bot: Bot) => {
    const key = botRefKey(bot)
    const on = selected.includes(key)
    setSelected(on ? selected.filter((x) => x !== key) : [...selected, key])
    setPopped(on ? null : key)
  }
  const renderMember = (bot: Bot, hostLabel?: string) => {
    const key = botRefKey(bot)
    const unavailable = elsewhere(bot)
    return (
      <BotGroupMemberRow
        key={key}
        bot={bot}
        purpose={purposes.get(key) ?? null}
        on={!unavailable && selected.includes(key)}
        pop={!unavailable && popped === key}
        disabled={saving || unavailable}
        describedBy={unavailable ? 'bot-group-same-computer' : undefined}
        hostLabel={hostLabel}
        onToggle={() => toggle(bot)}
      />
    )
  }
  const save = async () => {
    if (saving || missing || unchanged) {
      return
    }
    setError(null)
    setSaving(true)
    try {
      // A group whose bots share a computer lives there; one spanning computers lives here.
      const spans = pickHosts.size > 1 || (group?.remoteMembers?.length ?? 0) > 0
      const host = group ?? (spans ? { hostId: LOCAL_EXECUTION_HOST_ID } : picked[0])
      const local = picked.filter((bot) => bot.hostId === host.hostId)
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
      const { group: saved } = await callBotGroupRpc<{ group: BotGroup }>(
        host,
        group ? 'bots.groups.update' : 'bots.groups.create',
        group ? { groupId: group.id, revision: group.revision, ...roster } : roster
      )
      await refreshBotGroups()
      onClose()
      if (!group) {
        openCreatedBotGroup(saved)
      }
    } catch (error) {
      setError(botErrorText(error))
      setSaving(false)
    }
  }
  const submitLabel = group ? t('bots.groups.save', 'Save') : t('bots.groups.create', 'Create')
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) {
          onClose()
        }
      }}
    >
      <DialogContent
        size="form"
        showCloseButton
        busy={saving}
        scrollable
        aria-describedby={undefined}
        className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[480px] grid-rows-[auto_auto_auto_minmax(3.5rem,1fr)]"
      >
        <DialogHeader>
          <DialogTitle>
            {group
              ? t('bots.groups.manageMembers', 'Manage members')
              : t('bots.groups.newGroup', 'New group')}
          </DialogTitle>
        </DialogHeader>
        <div>
          <div className="flex items-center gap-2">
            <div className="grid size-9.5 shrink-0 place-items-center rounded-md border border-input bg-input/30">
              <BotGroupFaceCluster members={picked} />
            </div>
            <Label htmlFor="bot-group-name" className="sr-only">
              {t('bots.groups.name', 'Name')}
            </Label>
            <Input
              id="bot-group-name"
              variant="name"
              autoFocus
              readOnly={saving}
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
          {!group || !name ? (
            <BotNameSuggestion suggestion={suggestion} onTake={setName} compact />
          ) : null}
        </div>
        <div className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <Label id="bot-group-members">{t('bots.groups.members', 'Members')}</Label>
            <span className="text-xs text-muted-foreground tabular-nums">
              {selected.length > 0
                ? t('bots.groups.picked', '{{count}} picked', { count: selected.length })
                : null}
            </span>
          </div>
          {showFilter ? (
            <BotPickFilter
              value={query}
              onChange={setQuery}
              onFocus={() => setFilterUsed(true)}
              compact
            />
          ) : null}
        </div>
        <BotPickRows role="group" labelledBy="bot-group-members" compact stableHeight={showFilter}>
          {showFilter ? (
            <p
              role="status"
              aria-atomic="true"
              className={noMatches ? 'm-auto px-2 py-1.5 text-xs text-muted-foreground' : 'sr-only'}
            >
              {noMatches ? t('bots.search.noMatches', 'No matches') : null}
            </p>
          ) : null}
          {[...shownByHost].map(([hostId, bots]) => (
            <BotGroupMemberHostGroup
              key={hostId}
              hostId={hostId}
              showLabel={manyHosts}
              renderMembers={(hostLabel) => bots.map((bot) => renderMember(bot, hostLabel))}
            />
          ))}
        </BotPickRows>
        {someElsewhere ? (
          <p id="bot-group-same-computer" className="text-xs text-muted-foreground">
            {canMix
              ? t(
                  'bots.groups.pairedComputersOnly',
                  'Groups can add bots only from paired computers.'
                )
              : t('bots.groups.sameComputer', 'Bots in a group must be on the same computer.')}
          </p>
        ) : null}
        {removedDefault ? (
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {t(
              'bots.groups.removingDefault',
              'Removing {{name}} changes Replies to Only when mentioned.',
              { name: defaultName }
            )}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
            {error}
          </p>
        ) : null}
        {group && missing ? (
          <p role="status" className="text-xs text-muted-foreground">
            {missing}
          </p>
        ) : null}
        <DialogFooter
          start={
            group ? (
              <Button
                variant="ghost-destructive"
                size="sm"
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
            ) : missing ? (
              <span role="status" className="text-xs text-muted-foreground">
                {missing}
              </span>
            ) : null
          }
        >
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            {t('bots.groups.cancel', 'Cancel')}
          </Button>
          <Button
            size="sm"
            className="relative min-w-18"
            onClick={() => void save()}
            aria-busy={saving}
            aria-label={saving ? t('bots.groups.saving', 'Saving…') : undefined}
            disabled={saving || missing !== null || unchanged}
          >
            <span className={cn(saving && 'opacity-0 transition-opacity delay-200 duration-0')}>
              {submitLabel}
            </span>
            {saving ? (
              <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
                <LoadingSpinner className="size-3.5" />
              </span>
            ) : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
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

function missingText(missing: ReturnType<typeof botGroupMissing>): string | null {
  return missing === 'pickTwo'
    ? translate('bots.groups.pickTwo', 'Pick 2 or more bots')
    : missing === 'pickOne'
      ? translate('bots.groups.pickOne', 'Pick a bot')
      : missing === 'nameIt'
        ? translate('bots.groups.nameIt', 'Name the group')
        : null
}
