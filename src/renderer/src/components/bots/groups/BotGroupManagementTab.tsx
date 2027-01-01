import { ExternalLink, Settings, Trash2, UserMinus, Users } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { openBotHomeTab, useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { callBotGroupRpc } from '@/lib/bot-group-rpc'
import { refreshBotHostGroups } from '@/lib/bot-group-list'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import { useBotGroupDelete } from './use-bot-group-delete'
import {
  botGroupMemberBots,
  botGroupRosterWithoutMember
} from '#shared/bots/groups/bot-group-roster'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { useBotHostDown } from '@/lib/bot-host-views'
import { useBotNow } from '../needs-you/use-bot-now'
import { BotAvatar } from '../avatars/BotAvatar'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { botErrorText } from '../core/bot-presentation'

async function removeGroupMember(
  group: BotGroup,
  bot: Bot,
  onGroupChanged: ((group: BotGroup) => void) | undefined
): Promise<void> {
  const roster = botGroupRosterWithoutMember(group, bot)
  if (roster.botIds.length === 0) {
    return
  }
  const saved = await callBotGroupRpc(group, 'bots.groups.update', {
    groupId: group.id,
    revision: group.revision,
    ...roster
  })
  onGroupChanged?.(saved.group)
  await refreshBotHostGroups(group.hostId)
}

/** A group's Home companion tab, with each current member's status and controls. */
export function BotGroupManagementTab({
  group,
  onGroupChanged
}: {
  group: BotGroup
  onGroupChanged?: (group: BotGroup) => void
}): React.JSX.Element {
  const t = useTranslate()
  const bots = useBots()
  const members = useMemo(() => botGroupMemberBots(group, bots), [group, bots])
  const listedKeys = useMemo(() => new Set(bots.map(botRefKey)), [bots])
  const deleteGroup = useBotGroupDelete()
  const [removing, setRemoving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const remove = (bot: Bot): void => {
    const key = botRefKey(bot)
    if (removing !== null) {
      return
    }
    setError(null)
    setRemoving(key)
    void removeGroupMember(group, bot, onGroupChanged)
      .catch((caught: unknown) => setError(botErrorText(caught)))
      .finally(() => setRemoving(null))
  }

  return (
    <section
      aria-label={t('bots.groups.managementTab', 'Management')}
      className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
    >
      <div>
        <h2 className="text-sm font-semibold text-foreground">
          {t('bots.groups.managementTab', 'Management')}
        </h2>
      </div>
      {members.length > 0 ? (
        <div role="list" className="flex flex-col gap-2">
          {members.map((bot) => (
            <BotGroupManagementRow
              key={botRefKey(bot)}
              bot={bot}
              listed={listedKeys.has(botRefKey(bot))}
              canRemove={!(bot.hostId === group.hostId && group.members.length === 1)}
              removing={removing === botRefKey(bot)}
              onRemove={() => void remove(bot)}
            />
          ))}
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
          <Users className="size-5" />
          {t('bots.groups.panel.noMembers', 'No bots in this group')}
        </div>
      )}
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-auto border-t border-border pt-4">
        <Button variant="ghost-destructive" size="sm" onClick={() => void deleteGroup(group)}>
          <Trash2 className="size-3.5" />
          {t('bots.groups.deleteGroup', 'Delete group')}
        </Button>
      </div>
    </section>
  )
}

function BotGroupManagementRow({
  bot,
  listed,
  canRemove,
  removing,
  onRemove
}: {
  bot: Bot
  listed: boolean
  canRemove: boolean
  removing: boolean
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const now = useBotNow(bot)
  const down = useBotHostDown(bot.hostId)
  const unavailable = !listed || down !== null
  const status = bot.paused
    ? t('bots.row.paused', 'Paused')
    : unavailable
      ? t('bots.groups.unavailableBot', 'Unavailable bot')
      : now.needsYou > 0
        ? t('bots.row.permissionNeeded', 'Permission needed')
        : now.working > 0
          ? t('sidebar.cardSlot.working', 'Working')
          : t('bots.row.idle', 'Idle')
  const indicator =
    bot.paused || unavailable ? null : now.needsYou > 0 ? (
      <AgentStateDot state="waiting" title={null} />
    ) : now.working > 0 ? (
      <AgentStateDot state="working" title={null} />
    ) : (
      <AgentStateDot state="idle" title={null} />
    )
  return (
    <div
      role="listitem"
      className="flex items-center gap-3 rounded-lg border border-border/70 bg-card/40 px-3 py-2"
    >
      <BotAvatar bot={bot} className="size-9 shrink-0 rounded-full text-base" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-foreground">{bot.name}</div>
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {indicator}
          <span>{status}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={t('sidebar.unified.view', 'View')}
          title={t('sidebar.unified.view', 'View')}
          onClick={() => void openBotHomeTab(bot)}
        >
          <ExternalLink className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={t('bots.row.settings', 'Bot settings…')}
          title={t('bots.row.settings', 'Bot settings…')}
          onClick={() => openBotSettings(bot)}
        >
          <Settings className="size-3.5" />
        </Button>
        <Button
          variant="ghost-destructive"
          size="icon"
          className="size-8"
          aria-label={t('bots.teamShare.remove', 'Remove')}
          title={t('bots.teamShare.remove', 'Remove')}
          disabled={!canRemove || removing}
          onClick={onRemove}
        >
          <UserMinus className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export default BotGroupManagementTab
