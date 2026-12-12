// The Items all-clear line, as the desktop's BotItemsAllClear: "Nothing needs you" with a check, muted,
// at a row's height so it reads as a state rather than a section header. The page header already shows
// the bot, so the line carries no picture.
import { Text, View } from 'react-native'
import { CircleCheck, Inbox } from 'lucide-react-native'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { PhoneBot } from '../host-bots-operations'
import type { MobileBotGroupItemsRead } from '../use-mobile-bot-group-items'
import { spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export function MobileBotItemsAllClear({ groupName }: { groupName?: string } = {}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.row}>
      <CircleCheck size={15} strokeWidth={2} color={colors.textMuted} />
      <Text style={styles.text}>
        {groupName
          ? t('bots.groups.items.allClearInGroup', 'Nothing needs you in {{group}}', {
              group: groupName
            })
          : t('bots.items.empty.allClear', 'Nothing needs you')}
      </Text>
    </View>
  )
}

/** A group's: none while every member is paused, as on the desktop. */
export function MobileBotGroupItemsAllClear(p: {
  members: readonly PhoneBot[]
  groupName?: string
}) {
  return p.members.every((bot) => bot.paused) ? null : (
    <MobileBotItemsAllClear groupName={p.groupName} />
  )
}

export function MobileBotGroupItemsEmpty({ read }: { read: MobileBotGroupItemsRead }) {
  const t = useMobileTranslation()
  if (read.filterOn) {
    const message = !read.needsYouOnly
      ? t('bots.items.empty.filtered', 'No items match.')
      : read.scope === 'group' && read.group?.name
        ? t('bots.groups.items.allClearInGroup', 'Nothing needs you in {{group}}', {
            group: read.group.name
          })
        : t('bots.items.empty.needsYou', 'Nothing needs you.')
    return (
      <MobileNoMatchState
        message={message}
        onClear={read.clearFilter}
        clearLabel={t('bots.items.filter.clearAll', 'Clear filters')}
      />
    )
  }
  return (
    <MobileStateView
      icon={Inbox}
      title={t('bots.groups.items.emptyTitle', 'No items from this group yet')}
      action={
        read.members.length > 0
          ? {
              label: t('bots.groups.items.showEverything', 'Show everything'),
              onPress: () => read.setScope('all')
            }
          : null
      }
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: LIST_ROW_PADDING
  },
  text: { fontSize: typography.bodySize, color: colors.textMuted }
}))
