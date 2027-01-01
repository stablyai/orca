// A group's Items filter, as a page in its drawer: which bots, which room (or all their work), and
// Needs you only, as the desktop's group filter offers them.
import { useRef } from 'react'
import { ScrollView, type ScrollViewInstance, View } from 'react-native'
import { X } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { MobileSwitch } from '../components/controls/MobileSwitch'
import { FilterChip } from '../components/nav-bar/FilterChip'
import { SheetTopFade } from '../components/bottom-drawer/sheet-top-fade'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { mobileBotAvatarSource } from './host-bot-row-facts'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import type { MobileBotGroupItemsRead } from './use-mobile-bot-group-items'

export function MobileBotGroupItemsFilter({
  read,
  onDone
}: {
  read: MobileBotGroupItemsRead
  onDone: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const list = useRef<ScrollViewInstance>(null)
  const { members, botIds, setBotIds, needsYouOnly, setNeedsYouOnly, clearFilter } = read
  return (
    <View style={styles.page}>
      <SheetHeader
        title={t('bots.items.filter.label', 'Filter items')}
        leading={{
          label: t('bots.items.filter.clearAll', 'Clear filters'),
          symbol: 'reset',
          onPress: clearFilter
        }}
        trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: onDone }}
      />
      <SheetTopFade list={list} />
      <ScrollView ref={list} style={styles.root} contentContainerStyle={styles.scrollContent}>
        <SectionHeader title={t('bots.groups.items.filterShow', 'Show items from')} first />
        <ListGroup>
          <ListRow
            title={read.group?.name ?? t('bots.groups.group', 'Group')}
            selected={read.scope === 'group'}
            accessibilityRole="radio"
            onPress={() => read.setScope('group')}
          />
          <ListRow
            title={t('bots.groups.items.filterEverywhere', 'Everywhere')}
            selected={read.scope === 'all'}
            accessibilityRole="radio"
            onPress={() => read.setScope('all')}
          />
        </ListGroup>
        <SectionHeader title={t('bots.groups.items.filterBot', 'Bot')} />
        <ListGroup>
          {members.map((bot) => {
            const on = botIds === null || botIds.includes(bot.id)
            const open = read.openCount(bot)
            return (
              <ListRow
                key={bot.id}
                title={bot.name}
                leading={<MobileBotAvatar avatar={mobileBotAvatarSource(bot)} size={26} />}
                {...(open ? { value: String(open) } : {})}
                selected={on}
                accessibilityRole="checkbox"
                onPress={() => {
                  const current = botIds ?? members.map((member) => member.id)
                  const next = on ? current.filter((id) => id !== bot.id) : [...current, bot.id]
                  // Every bot, or none, is the same list: all of them.
                  setBotIds(next.length === 0 || next.length === members.length ? null : next)
                }}
              />
            )
          })}
        </ListGroup>
        <View style={styles.gap} />
        <ListGroup>
          <ListRow
            title={t('bots.items.filter.needsYou', 'Needs you only')}
            accessory={
              <MobileSwitch
                value={needsYouOnly}
                onValueChange={setNeedsYouOnly}
                accessibilityLabel={t('bots.items.filter.needsYou', 'Needs you only')}
              />
            }
          />
        </ListGroup>
      </ScrollView>
    </View>
  )
}

/** Says the list also shows work from outside the group; tapping it goes back to the group's own. */
export function MobileBotGroupScopeChip({ onRemove }: { onRemove: () => void }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const name = t('bots.groups.items.filterEverywhere', 'Everywhere')
  return (
    <View style={styles.chip}>
      <FilterChip
        active
        icon={X}
        label={name}
        accessibilityLabel={`${name}, ${t('bots.items.filter.clear', 'Clear filter')}`}
        onPress={onRemove}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: { flex: 1 },
  page: { flex: 1, backgroundColor: colors.sheetSurface },
  scrollContent: { paddingBottom: spacing.lg },
  gap: { height: spacing.lg },
  chip: { alignSelf: 'flex-start', paddingHorizontal: spacing.lg }
}))
