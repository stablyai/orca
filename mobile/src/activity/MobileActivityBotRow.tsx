import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import { accessRequestPerson } from '../../../src/shared/bots/bot-access-request'
import { formatBotItemNumber } from '../../../src/shared/bots/bot-items'
import { AgentRelativeTime } from '../agents/presentation/AgentRelativeTime'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { MobileBotAvatar } from '../bots/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { itemQuestionLine } from '../bots/items/MobileBotItemRow'
import { homeListStylesSheet } from '../home/home-list-styles'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import type { ActivityEntry } from './activity-entries'

type BotEntry = Extract<ActivityEntry, { kind: 'item' | 'access' }>

/** A bot's item or access request waiting on the owner, drawn on the agent rows' columns. */
export const MobileActivityBotRow = memo(function MobileActivityBotRow(props: {
  entry: BotEntry
  nameDesktop: boolean
  onOpen: (entry: BotEntry) => void
}) {
  const t = useMobileTranslation()
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const { entry } = props
  const { bot } = entry
  const title =
    entry.kind === 'item'
      ? `${formatBotItemNumber(entry.item.number)} ${entry.item.title}`
      : t('activity.access.title', '{{person}} wants to ask {{bot}}', {
          person: accessRequestPerson(entry.request),
          bot: bot.title
        })
  const stateWord =
    entry.kind === 'item'
      ? t('agents.sections.needsYou', 'Needs you')
      : t('activity.access.state', 'Access request')
  const detail =
    entry.kind === 'item'
      ? (itemQuestionLine(entry.item, t) ?? '')
      : [entry.request.source === 'slack' ? 'Slack' : 'Linear', entry.request.workspaceName]
          .filter(Boolean)
          .join(' · ')
  const place = [bot.title, props.nameDesktop ? bot.hostLabel : null].filter(Boolean).join(' · ')
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, stateWord, detail || null, place].filter(Boolean).join(', ')}
      onPress={() => props.onOpen(entry)}
      style={({ pressed }) => [
        homeListStyles.row,
        styles.row,
        pressed && homeListStyles.rowPressed
      ]}
    >
      <View
        style={homeListStyles.status}
        accessible={false}
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <AgentSpinner status="waiting" />
      </View>
      <View style={styles.text}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {entry.at > 0 ? <AgentRelativeTime at={entry.at} style={styles.time} /> : null}
        </View>
        <Text style={styles.preview} numberOfLines={1}>
          <Text style={styles.stateNeedsYou}>{stateWord}</Text>
          {detail ? ` · ${detail}` : ''}
        </Text>
        <View style={styles.footer}>
          <MobileBotAvatar avatar={mobileBotAvatarSource(bot.bot, bot.computerKey)} size={13} />
          <Text style={styles.place} numberOfLines={1}>
            {place}
          </Text>
        </View>
      </View>
    </Pressable>
  )
}, areStructurallyEqual)

// The agent rows' text column, so both kinds of row line up in one card.
const stylesSheet = themedStyleSheet((colors) => ({
  row: { backgroundColor: colors.sheetGroup },
  text: { flex: 1, minWidth: 0, paddingTop: 9, paddingBottom: 10, paddingRight: 14, gap: 3 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '500', color: colors.textPrimary },
  time: { ...type.meta, flexShrink: 0, color: colors.textMuted },
  preview: { ...type.rowSubtitle, color: colors.textSecondary },
  stateNeedsYou: { color: colors.agentQuestionText, fontWeight: '600' },
  footer: { flexDirection: 'row', alignItems: 'center', gap: 6, minWidth: 0 },
  place: { ...type.meta, flexShrink: 1, minWidth: 0, color: colors.textMuted }
}))
