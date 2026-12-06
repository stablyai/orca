// A group's Items filter, as a page in its drawer: which bots, which room (or all their work), and
// Needs you only, as the desktop's group filter offers them.
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { ListRow } from '../ui/components/ListRow'
import { ListSection } from '../ui/components/ListSection'
import { SheetHeader } from '../ui/components/sheet-header'
import { ScrollView, View } from '../ui/primitives'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './MobileBotAvatar'
import type { MobileBotGroupItemsRead } from './use-mobile-bot-group-items'

export function MobileBotGroupItemsFilter({
  read,
  onDone
}: {
  read: MobileBotGroupItemsRead
  onDone: () => void
}) {
  const t = useMobileTranslation()
  const { members, botIds, setBotIds, needsYouOnly, setNeedsYouOnly, clearFilter } = read
  return (
    <View className="flex-1 bg-popover">
      <SheetHeader
        kind="form"
        title={t('bots.items.filter.label', 'Filter items')}
        cancel={{
          label: t('bots.items.filter.clearAll', 'Clear filters'),
          onPress: clearFilter
        }}
        confirm={{ label: t('common.done', 'Done'), onPress: onDone }}
      />
      <ScrollView className="flex-1" contentContainerClassName="pb-4">
        <ListSection header={t('bots.groups.items.filterBot', 'Bot')} first className="-mx-4">
          {members.map((bot) => {
            const on = botIds === null || botIds.includes(bot.id)
            const open = read.openCount(bot)
            return (
              <ListRow
                key={bot.id}
                title={bot.name}
                leading={{
                  kind: 'custom',
                  node: <MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={24} />,
                  width: 24
                }}
                {...(open ? { value: String(open) } : {})}
                selected={on}
                role="checkbox"
                onPress={() => {
                  const current = botIds ?? members.map((member) => member.id)
                  const next = on ? current.filter((id) => id !== bot.id) : [...current, bot.id]
                  // Every bot, or none, is the same list: all of them.
                  setBotIds(next.length === 0 || next.length === members.length ? null : next)
                }}
              />
            )
          })}
        </ListSection>
        <ListSection className="-mx-4">
          <ListRow
            title={t('bots.items.filter.needsYou', 'Needs you only')}
            toggle={{ value: needsYouOnly, onValueChange: setNeedsYouOnly }}
          />
        </ListSection>
      </ScrollView>
    </View>
  )
}
