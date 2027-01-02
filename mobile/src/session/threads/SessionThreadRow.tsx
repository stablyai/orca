import { Pressable, Text, View } from 'react-native'
import { BOT_HOME_NAME } from '#shared/bots/chats/bot-home-of'
import { agentListPreview } from '../../agents/agent-list-row-text'
import { agentStatusGroup, type AgentListRow } from '../../agents/agent-list-rows'
import { agentRowGlyph } from '../../agents/agent-row-glyph'
import { AgentRelativeTime } from '../../agents/presentation/AgentRelativeTime'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { markdownPreviewLine } from '../../components/markdown/parsing/markdown-preview-line'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { agentStateLabel } from '../../worktree/agent-lineage/agent-row-display'
import { mobileAgentAskLine } from '../tabs/mobile-session-tab-rows'

/** A thread by its own name; a bot's Home chat, named alike for every bot, by the bot's. */
export function sessionThreadTitle({ title, entry }: AgentListRow): string {
  return title === BOT_HOME_NAME ? entry.workspaceName : markdownPreviewLine(title) || title
}

/** What a waiting thread asks for, else what it does or last said. */
export function sessionThreadLine(row: AgentListRow, t: Translate): string {
  if (row.stale) {
    return row.entry.workspaceName
  }
  const { agent } = row.entry
  const group = agentStatusGroup(row.dotState)
  const ask = group === 'needs-you' ? mobileAgentAskLine(agent, row.dotState, t) : null
  return (
    (ask
      ? [ask.stateWord, ask.content].filter(Boolean).join(' ')
      : agentListPreview(agent, group, row.title)) || agentStateLabel(row.dotState, t)
  )
}

export function SessionThreadRow({
  row,
  open,
  onPress
}: {
  row: AgentListRow
  /** The thread on screen. */
  open: boolean
  onPress: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const title = sessionThreadTitle(row)
  const line = sessionThreadLine(row, t)
  // Its WSL or server, by name; the computer itself needs none.
  const server = row.entry.executionHost?.label
  const group = row.stale ? null : agentStatusGroup(row.dotState)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, server, line].filter(Boolean).join(', ')}
      accessibilityState={{ selected: open }}
      aria-current={open}
      onPress={onPress}
      style={({ pressed }) => [styles.row, (open || pressed) && styles.marked]}
    >
      <View style={styles.status}>
        <AgentSpinner status={row.stale ? null : agentRowGlyph(row)} largeQuestion />
      </View>
      <View style={styles.text}>
        <View style={styles.titleLine}>
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {row.timeAt > 0 ? <AgentRelativeTime at={row.timeAt} style={styles.time} /> : null}
        </View>
        <Text
          style={[
            styles.line,
            group === 'needs-you' && styles.asks,
            group === 'failed' && styles.failed
          ]}
          numberOfLines={1}
        >
          {server ? <Text style={styles.server}>{`${server} · `}</Text> : null}
          {line}
        </Text>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginHorizontal: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 9,
    borderRadius: radii.control
  },
  marked: { backgroundColor: colors.translucentFill },
  status: { width: 22, height: 22, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, minWidth: 0 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '500', color: colors.textPrimary },
  time: { ...type.meta, flexShrink: 0, color: colors.textMuted },
  line: { ...type.rowSubtitle, color: colors.textSecondary },
  server: { color: colors.textSecondary },
  asks: { color: colors.agentQuestionText },
  failed: { color: colors.statusRed }
}))
