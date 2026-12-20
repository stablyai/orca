import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroupItemsScope } from '../../../../shared/bots/bot-group-items-scope'

/** "Ana", "Ana or Bo", "Ana, Bo or Cy". */
function botNames(bots: readonly Bot[], t: Translate): string {
  const names = bots.map((bot) => bot.name)
  const last = names.pop()
  return names.length === 0
    ? (last ?? '')
    : t('bots.groups.items.orNames', '{{names}} or {{last}}', { names: names.join(', '), last })
}

export function BotGroupItemsEmptyNote({
  groupName,
  scope,
  named,
  filteredBots,
  needsYouOnly,
  onClearFilters,
  onShowEverywhere
}: {
  groupName: string
  scope: BotGroupItemsScope
  named: string
  filteredBots: readonly Bot[]
  needsYouOnly: boolean
  onClearFilters: () => void
  onShowEverywhere: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (named) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
        <ListChecks className="size-5" />
        <b className="text-[13px] font-medium text-foreground">
          {filteredBots.length > 0
            ? needsYouOnly
              ? t('bots.groups.items.emptyBotsNeedsYou', 'Nothing from {{names}} needs you', {
                  names: botNames(filteredBots, t)
                })
              : t('bots.groups.items.emptyBots', 'No items from {{names}}', {
                  names: botNames(filteredBots, t)
                })
            : needsYouOnly
              ? scope === 'group'
                ? t('bots.groups.items.allClearInGroup', 'Nothing needs you in {{group}}', {
                    group: groupName
                  })
                : t('bots.items.empty.needsYou', 'Nothing needs you.')
              : t('bots.items.empty.filtered', 'No items match.')}
        </b>
        <Button variant="outline" size="xs" onClick={onClearFilters}>
          {t('bots.items.filter.clearAll', 'Clear filters')}
        </Button>
      </div>
    )
  }
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
      <ListChecks className="size-5" />
      <b className="text-[13px] font-medium text-foreground">
        {t('bots.groups.items.emptyTitle', 'No items from this group yet')}
      </b>
      <Button variant="outline" size="xs" onClick={onShowEverywhere}>
        {t('bots.groups.items.showEverywhere', 'Show everywhere')}
      </Button>
    </div>
  )
}
