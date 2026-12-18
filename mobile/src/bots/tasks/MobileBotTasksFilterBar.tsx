import { useMemo } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { ChevronDown, Search, X } from 'lucide-react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { BotTasksStatusFilter } from './bot-tasks-filter'

/**
 * Slim search bar + horizontally scrollable compact filter pills (`flexShrink: 0`)
 * designed for zero wrapping or clipping on narrow folded Duo viewports.
 */
export function MobileBotTasksFilterBar({
  searchQuery,
  onChangeSearch,
  statusFilter,
  onSelectStatus,
  needsYouCount,
  showBotPill,
  selectedBotName,
  onOpenBotPicker,
  showMachinePill,
  selectedMachineName,
  onOpenMachinePicker
}: {
  searchQuery: string
  onChangeSearch: (next: string) => void
  statusFilter: BotTasksStatusFilter
  onSelectStatus: (next: BotTasksStatusFilter) => void
  needsYouCount: number
  showBotPill: boolean
  selectedBotName: string | null
  onOpenBotPicker: () => void
  showMachinePill: boolean
  selectedMachineName: string | null
  onOpenMachinePicker: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()

  const statusPills: readonly { id: BotTasksStatusFilter; label: string }[] = useMemo(
    () => [
      { id: 'all_open', label: t('bots.tasks.filter.allOpen', 'All open') },
      {
        id: 'needs_you',
        label:
          needsYouCount > 0
            ? t('bots.tasks.filter.needsYouCount', 'Needs you ({{count}})', {
                count: needsYouCount
              })
            : t('bots.tasks.filter.needsYou', 'Needs you')
      },
      { id: 'working', label: t('bots.items.status.working', 'In progress') },
      { id: 'waiting', label: t('bots.items.status.waiting', 'Waiting') },
      { id: 'planned', label: t('bots.items.status.planned', 'Planned') },
      { id: 'closed', label: t('bots.tasks.filter.closed', 'Closed') }
    ],
    [t, needsYouCount]
  )

  return (
    <>
      <View style={styles.searchWrap}>
        <View style={styles.searchBox}>
          <Search size={15} color={colors.textMuted} />
          <TextInput
            testID="bot-tasks-search-input"
            style={styles.searchInput}
            value={searchQuery}
            onChangeText={onChangeSearch}
            placeholder={t('bots.tasks.searchPlaceholder', 'Search tasks, bots, machines…')}
            placeholderTextColor={colors.textMuted}
            returnKeyType="search"
            clearButtonMode="never"
          />
          {searchQuery.length > 0 ? (
            <Pressable
              testID="bot-tasks-search-clear"
              accessibilityRole="button"
              accessibilityLabel={t('common.clear', 'Clear')}
              onPress={() => onChangeSearch('')}
              hitSlop={8}
            >
              <X size={15} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>

      <View style={styles.pillsWrap}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillsRow}
        >
          {statusPills.map((pill) => {
            const active = statusFilter === pill.id
            return (
              <Pressable
                key={pill.id}
                testID={`bot-tasks-pill-${pill.id}`}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => onSelectStatus(pill.id)}
                style={({ pressed }) => [
                  styles.pill,
                  active && styles.pillActive,
                  pressed && styles.pressed
                ]}
              >
                <Text style={[styles.pillText, active && styles.pillTextActive]} numberOfLines={1}>
                  {pill.label}
                </Text>
              </Pressable>
            )
          })}

          {showBotPill ? (
            <Pressable
              testID="bot-tasks-pill-bot"
              accessibilityRole="button"
              onPress={onOpenBotPicker}
              style={({ pressed }) => [
                styles.pill,
                selectedBotName !== null && styles.pillActive,
                pressed && styles.pressed
              ]}
            >
              <Text
                style={[styles.pillText, selectedBotName !== null && styles.pillTextActive]}
                numberOfLines={1}
              >
                {selectedBotName ?? t('bots.tasks.filter.bot', 'Bot')}
              </Text>
              <ChevronDown
                size={13}
                color={selectedBotName !== null ? colors.textPrimary : colors.textMuted}
              />
            </Pressable>
          ) : null}

          {showMachinePill ? (
            <Pressable
              testID="bot-tasks-pill-machine"
              accessibilityRole="button"
              onPress={onOpenMachinePicker}
              style={({ pressed }) => [
                styles.pill,
                selectedMachineName !== null && styles.pillActive,
                pressed && styles.pressed
              ]}
            >
              <Text
                style={[styles.pillText, selectedMachineName !== null && styles.pillTextActive]}
                numberOfLines={1}
              >
                {selectedMachineName ?? t('bots.tasks.filter.machine', 'Machine')}
              </Text>
              <ChevronDown
                size={13}
                color={selectedMachineName !== null ? colors.textPrimary : colors.textMuted}
              />
            </Pressable>
          ) : null}
        </ScrollView>
      </View>
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  searchWrap: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xs
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    height: 36,
    paddingHorizontal: spacing.sm + 2,
    borderRadius: radii.surface,
    backgroundColor: colors.bgPanel
  },
  searchInput: {
    flex: 1,
    ...type.body,
    color: colors.textPrimary,
    paddingVertical: 0
  },
  pillsWrap: {
    paddingBottom: spacing.xs
  },
  pillsRow: {
    paddingHorizontal: spacing.md,
    gap: spacing.xs,
    alignItems: 'center'
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
    paddingHorizontal: spacing.sm + 2,
    paddingVertical: 6,
    borderRadius: radii.pill,
    backgroundColor: colors.bgPanel
  },
  pillActive: {
    backgroundColor: colors.bgRaised
  },
  pillText: {
    ...type.footnote,
    color: colors.textSecondary,
    fontWeight: '500'
  },
  pillTextActive: {
    color: colors.textPrimary,
    fontWeight: '600'
  },
  pressed: {
    opacity: feedback.pressedOpacity
  }
}))
