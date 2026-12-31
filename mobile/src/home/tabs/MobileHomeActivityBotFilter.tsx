import { ChevronDown } from 'lucide-react-native'
import { useMemo, useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { NavBarSubtitleText } from '../../components/nav-bar/NavBar'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import type { ActivityBotRow } from '../../activity/activity-entries'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

const LINE_HIT_SLOP: { top: number; bottom: number; left: number; right: number } = {
  top: 3,
  bottom: spacing.md,
  left: spacing.sm,
  right: spacing.sm
}

function MobileHomeActivityBotFilterLine(props: {
  label: string
  accessibilityLabel: string
  onPress: () => void
}) {
  const colors = useMobileColors()
  return (
    <Pressable
      onPress={props.onPress}
      hitSlop={LINE_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel}
      style={({ pressed }) => [styles.line, pressed && pressedStyle]}
    >
      <NavBarSubtitleText>{props.label}</NavBarSubtitleText>
      <ChevronDown size={12} color={colors.textSecondary} strokeWidth={2.2} />
    </Pressable>
  )
}

function botFilterLabel(
  t: ReturnType<typeof useMobileTranslation>,
  selectedBots: readonly ActivityBotRow[],
  selectedKeys: readonly string[]
): string {
  const count = selectedKeys.length
  if (count === 0) {
    return t('activity.filter.allBots', 'All bots')
  }
  if (count === 1 && selectedBots.length === 1) {
    return selectedBots[0].title
  }
  return count === 1
    ? t('activity.filter.botsSelected_one', '{{count}} bot', { count })
    : t('activity.filter.botsSelected_other', '{{count}} bots', { count })
}

/** Activity's bot multi-select: the trigger under the title and the drawer it opens. */
export function useHomeActivityBotFilter(props: {
  botRows: readonly ActivityBotRow[]
  hostFilter: string | null
  selectedKeys: readonly string[]
  onToggleBot: (key: string) => void
  onClearBots: () => void
}): { trigger: ReactNode; picker: ReactNode } {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  const { botRows, hostFilter, selectedKeys, onToggleBot, onClearBots } = props
  const scopedBots = useMemo(
    () => botRows.filter((bot) => hostFilter === null || bot.pairedHostId === hostFilter),
    [botRows, hostFilter]
  )
  const selectedBots = useMemo(
    () => botRows.filter((bot) => selectedKeys.includes(bot.key)),
    [botRows, selectedKeys]
  )
  const choosable = scopedBots.length > 0 || selectedKeys.length > 0
  if (open && !choosable) {
    setOpen(false)
  }
  if (!choosable) {
    return { trigger: null, picker: null }
  }
  const label = botFilterLabel(t, selectedBots, selectedKeys)
  const showHost = new Set(scopedBots.map((bot) => bot.placeKey)).size > 1
  return {
    trigger: (
      <MobileHomeActivityBotFilterLine
        label={label}
        accessibilityLabel={t('activity.filter.chooseBots', '{{label}}, choose bots', {
          label
        })}
        onPress={() => setOpen(true)}
      />
    ),
    picker: (
      <BottomDrawer visible={open} onClose={() => setOpen(false)}>
        <SheetHeader
          title={t('activity.filter.bots', 'Bots')}
          trailing={{ label: t('common.done', 'Done'), onPress: () => setOpen(false) }}
        />
        <BotFilterContent
          scopedBots={scopedBots}
          selectedKeys={selectedKeys}
          showHost={showHost}
          onToggleBot={onToggleBot}
          onClearBots={onClearBots}
        />
      </BottomDrawer>
    )
  }
}

function BotFilterContent(props: {
  scopedBots: readonly ActivityBotRow[]
  selectedKeys: readonly string[]
  showHost: boolean
  onToggleBot: (key: string) => void
  onClearBots: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(sheetStyles)
  return (
    <View style={styles.content}>
      <ListGroup>
        <ListRow
          key="all-bots"
          title={t('activity.filter.allBots', 'All bots')}
          selected={props.selectedKeys.length === 0}
          accessibilityRole="checkbox"
          onPress={props.onClearBots}
        />
      </ListGroup>
      {props.scopedBots.length > 0 ? (
        <ListGroup>
          {props.scopedBots.map((bot) => (
            <ListRow
              key={bot.key}
              title={bot.title}
              subtitle={props.showHost ? bot.hostLabel : undefined}
              leading={
                <MobileBotAvatar
                  avatar={mobileBotAvatarSource(bot.bot, bot.computerKey)}
                  size={26}
                />
              }
              selected={props.selectedKeys.includes(bot.key)}
              accessibilityRole="checkbox"
              onPress={() => props.onToggleBot(bot.key)}
            />
          ))}
        </ListGroup>
      ) : (
        <Text style={styles.empty}>{t('activity.filter.noBots', 'No bots available')}</Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: 5, minWidth: 0, flexShrink: 1 }
})

const sheetStyles = themedStyleSheet((colors) => ({
  content: { gap: spacing.sm },
  empty: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    paddingHorizontal: spacing.lg
  }
}))
