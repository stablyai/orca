import { ScrollView, View } from 'react-native'
import { Check, Pause, WifiOff } from 'lucide-react-native'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotAvatar } from '../MobileBotAvatar'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { MobileBotTarget } from './all-mobile-bot-targets'

export type GroupedBotTargets = {
  hostName: string
  targets: MobileBotTarget[]
}

export function MobileNewBotTaskBotPicker({
  groupedTargets,
  showMachineBadges,
  selectedKey,
  onPick,
  onBack
}: {
  groupedTargets: readonly GroupedBotTargets[]
  showMachineBadges: boolean
  selectedKey: string | null
  onPick: (target: MobileBotTarget) => void
  onBack: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()

  return (
    <View style={styles.page}>
      <SheetHeader
        title={t('bots.tasks.assignToBot', 'Assign to Bot')}
        onBack={{
          label: t('bots.tasks.newTask', 'New task'),
          onPress: onBack
        }}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.pickerContent}
        keyboardShouldPersistTaps="handled"
      >
        {groupedTargets.map((group) => (
          <View key={group.hostName} style={styles.pickerGroup}>
            {showMachineBadges ? <SectionHeader title={group.hostName} /> : null}
            <ListGroup>
              {group.targets.map((target) => {
                const selected = selectedKey === target.key
                const statusNote = !target.online
                  ? t('bots.tasks.offline', 'Offline')
                  : target.bot.paused
                    ? t('bots.tasks.paused', 'Paused')
                    : undefined
                return (
                  <ListRow
                    key={target.key}
                    testID={`new-task-bot-option-${target.bot.id}`}
                    title={target.bot.name}
                    subtitle={statusNote}
                    leading={
                      <MobileBotAvatar avatar={mobileBotAvatarSource(target.bot)} size={28} />
                    }
                    accessory={
                      <View style={styles.pickerAccessory}>
                        {!target.online ? (
                          <WifiOff size={14} color={colors.textMuted} />
                        ) : target.bot.paused ? (
                          <Pause size={14} color={colors.textMuted} />
                        ) : null}
                        {selected ? (
                          <Check size={16} color={colors.accentBlue} strokeWidth={2.5} />
                        ) : null}
                      </View>
                    }
                    onPress={() => onPick(target)}
                  />
                )
              })}
            </ListGroup>
          </View>
        ))}
      </ScrollView>
    </View>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  page: { flex: 1 },
  scroll: { flex: 1 },
  pickerContent: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.sm
  },
  pickerGroup: { gap: spacing.xs },
  pickerAccessory: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs }
}))
