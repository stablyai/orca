import { ListChecks } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'

/** "Ana", "Ana or Bo", "Ana, Bo or Cy". */
function botNames(bots: readonly Bot[], t: Translate): string {
  const names = bots.map((bot) => bot.name)
  const last = names.pop()
  return names.length === 0
    ? (last ?? '')
    : t('bots.groups.items.orNames', '{{names}} or {{last}}', { names: names.join(', '), last })
}

/** A group's Items list with a filter on and nothing matching it. */
export function BotGroupItemsFilteredEmpty({
  bots,
  needsYou,
  groupName,
  onClear
}: {
  /** The filter's members; empty for all. */
  bots: readonly Bot[]
  needsYou: boolean
  /** Null when the list shows every chat, not only the group's. */
  groupName: string | null
  onClear: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-12 text-center text-xs text-muted-foreground">
      <ListChecks className="size-5" />
      <b className="text-[13px] font-medium text-foreground">
        {bots.length > 0
          ? needsYou
            ? t('bots.groups.items.emptyBotsNeedsYou', 'Nothing from {{names}} needs you', {
                names: botNames(bots, t)
              })
            : t('bots.groups.items.emptyBots', 'No items from {{names}}', {
                names: botNames(bots, t)
              })
          : needsYou
            ? groupName !== null
              ? t('bots.groups.items.allClearInGroup', 'Nothing needs you in {{group}}', {
                  group: groupName
                })
              : t('bots.items.empty.needsYou', 'Nothing needs you.')
            : t('bots.items.empty.filtered', 'No items match.')}
      </b>
      <Button variant="outline" size="xs" onClick={onClear}>
        {t('bots.items.filter.clearAll', 'Clear filters')}
      </Button>
    </div>
  )
}
