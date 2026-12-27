import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotGroupItemsScope } from '#shared/bots/groups/bot-group-items-scope'
import { BotItemsLoading } from '../items/list/BotItemsLoading'
import { BotItemsReadFailed } from '../items/list/BotItemsReadFailed'
import { BotGroupItemsFilteredEmpty } from './BotGroupItemsFilteredEmpty'

function hasPairedScopeLimitation(
  group: Pick<BotGroup, 'hostId' | 'remoteMembers'>,
  members: readonly Bot[],
  shownScope: BotGroupItemsScope,
  shownBots: readonly Bot[],
  ready: boolean
): boolean {
  if (!ready || shownScope !== 'group') {
    return false
  }
  const hasPairedMembers =
    members.some((bot) => bot.hostId !== group.hostId) || (group.remoteMembers?.length ?? 0) > 0
  return (
    hasPairedMembers &&
    (shownBots.length === 0 || shownBots.some((bot) => bot.hostId !== group.hostId))
  )
}

/** Empty, loading, initial failure, and paired-computer scope notices for a group's Items panel. */
export function BotGroupItemsEmptyState({
  group,
  members,
  ready,
  rows,
  offline = false,
  failedRetry,
  shownScope,
  shownBots,
  needsYou,
  onClearFilters,
  onShowEverywhere
}: {
  group: Pick<BotGroup, 'hostId' | 'name' | 'remoteMembers'>
  members: readonly Bot[]
  ready: boolean
  rows: boolean
  offline?: boolean
  failedRetry: (() => void) | null
  shownScope: BotGroupItemsScope
  shownBots: readonly Bot[]
  needsYou: boolean
  onClearFilters: () => void
  onShowEverywhere: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const pairedLimited = hasPairedScopeLimitation(group, members, shownScope, shownBots, ready)
  const pairedNote = t(
    'bots.groups.items.pairedScopeNote',
    'Items from paired computers appear under Everywhere.'
  )
  const pairedBar = pairedLimited ? (
    <div
      role="status"
      className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1">{pairedNote}</span>
      <Button variant="outline" size="xs" onClick={onShowEverywhere}>
        {t('bots.groups.items.showEverywhere', 'Show everywhere')}
      </Button>
    </div>
  ) : null

  if (members.length === 0) {
    return pairedBar
  }
  if (failedRetry && !ready) {
    return (
      <fieldset disabled={offline} className="contents">
        <BotItemsReadFailed onRetry={failedRetry} />
      </fieldset>
    )
  }
  if (!ready) {
    return rows ? null : <BotItemsLoading />
  }
  if (rows) {
    return pairedBar
  }
  if (shownScope === 'all' || shownBots.length > 0 || needsYou) {
    return (
      <>
        <fieldset disabled={offline} className="contents">
          <BotGroupItemsFilteredEmpty
            bots={shownBots}
            needsYou={needsYou}
            groupName={shownScope === 'group' ? group.name : null}
            onClear={onClearFilters}
          />
        </fieldset>
        {pairedBar}
      </>
    )
  }
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
      <ListChecks className="size-5" />
      <b className="text-[13px] font-medium text-foreground">
        {t('bots.groups.items.emptyTitle', 'No items from this group yet')}
      </b>
      {pairedLimited ? <p role="status">{pairedNote}</p> : null}
      <Button variant="outline" size="xs" onClick={onShowEverywhere}>
        {t('bots.groups.items.showEverywhere', 'Show everywhere')}
      </Button>
    </div>
  )
}
