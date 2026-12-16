import { agentShownMessage } from '../../../../../src/shared/agent-status/presentation/agent-shown-message'
import { agentNoUpdateLabel } from '../../../../../src/shared/agent-status/presentation/agent-row-decay-state'
import { MobileForkMarkedName } from '../../../session/fork/MobileForkMarkedName'
import { UNPROVEN_SUBAGENT_ID } from '../../../session/native-chat/subagent-transcript-request'
import { mobileForkAccessibleName } from '../../../session/fork/mobile-fork-marked-name'
import { memo, useMemo, type ReactNode } from 'react'
import { Bell } from 'lucide-react-native'
import { listedAgentVerdict } from '../../../agents/agent-list-rows'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Pressable, Text, View } from 'react-native'
import type { RuntimeWorktreeAgentRow } from '../../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { spacing, pressedStyle } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import {
  agentDisplayForkedLead,
  agentDisplayLabel,
  agentDotState,
  agentRowTimeAt,
  formatTimeAgo
} from '../agent-row-display'
import { AgentStateDot } from '../../../agents/presentation/AgentStateDot'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import type { AgentChildRowModel } from '../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import { mobileAgentChildRowText } from '../mobile-agent-child-row-text'
import { resolveWorktreeSubagentTranscriptTarget } from '../worktree-subagent-transcript-target'

export const AGENT_ROW_INDENT_PER_DEPTH = 14

type Props = {
  agent: RuntimeWorktreeAgentRow
  depth: number
  now: number
  // Use workspace’s unvisited signal for agent bold/foreground too, matching desktop.
  unvisited: boolean
  childRow?: AgentChildRowModel
  isReadOnly?: boolean
  /** A child row opens its own transcript inside the parent session, not a new pane. */
  onChildPress?: (transcriptAgentId: string) => void
  onPress?: (paneKey: string) => void
  onLongPress?: () => void
  trailing?: ReactNode
}

// Match compact desktop DashboardAgentRow: state→identity→message/prompt→age.
function WorktreeAgentRowComponent({
  agent,
  depth,
  now,
  unvisited,
  childRow,
  isReadOnly,
  onChildPress,
  onPress,
  onLongPress,
  trailing
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // Null when the transcript cannot be proven; such a child row opens the parent instead.
  const transcriptAgentId = useMemo(
    () => (childRow ? resolveWorktreeSubagentTranscriptTarget(childRow, agent) : null),
    [agent, childRow]
  )
  const dotState = childRow?.displayState ?? agentDotState(agent, now)
  // Visuals render only in transcript; row keeps surrounding prose and treats visual-only reply as empty.
  const reply = agent.lastAssistantMessage
  const label = agentDisplayLabel(
    reply
      ? {
          ...agent,
          lastAssistantMessage: withoutNativeChatVisualDirectiveLines(agentShownMessage(reply))
        }
      : agent,
    now,
    t
  )
  const forkedLead = agentDisplayForkedLead(agent, label)
  const childText = childRow ? mobileAgentChildRowText(childRow, now, t) : null
  const timeAt = childRow ? childRow.firstObservedAt : agentRowTimeAt(agent)
  // Like desktop, a silent row reports how long since its last update, not when its turn began.
  const ts =
    childRow && timeAt <= 0
      ? ''
      : !childRow && dotState === 'unverifiable'
        ? agentNoUpdateLabel(agent, now)
        : formatTimeAgo(timeAt, now, t)

  const content = (
    <View style={[styles.row, { paddingLeft: depth * AGENT_ROW_INDENT_PER_DEPTH }]}>
      <AgentStateDot state={dotState} />
      {/* Use desktop-style agent identity logo instead of two-letter code. */}
      {!childRow && agent.agentType ? (
        <MobileAgentIcon agentId={agent.agentType} size={13} />
      ) : null}
      <Text
        style={[styles.label, unvisited && styles.labelUnvisited]}
        numberOfLines={1}
        accessibilityLabel={
          !childText && forkedLead
            ? `${mobileForkAccessibleName(forkedLead.name, t)}${forkedLead.rest}`
            : undefined
        }
      >
        {childText ? (
          <>
            {childText.lead}
            {childText.trail ? ` · ${childText.trail}` : ''}
          </>
        ) : forkedLead ? (
          <>
            <MobileForkMarkedName name={forkedLead.name} />
            {forkedLead.rest}
          </>
        ) : (
          label
        )}
      </Text>
      {!childRow && listedAgentVerdict(agent)?.unread ? (
        <Bell
          size={12}
          color={colors.statusAmber}
          fill={colors.statusAmber}
          accessibilityLabel={t('agents.list.unread', 'Unread')}
        />
      ) : null}
      {trailing}
      <Text style={styles.time}>{ts}</Text>
    </View>
  )
  const pressable = childRow && onChildPress ? true : onPress !== undefined
  return pressable ? (
    <Pressable
      style={({ pressed }) => pressed && pressedStyle}
      disabled={isReadOnly}
      accessibilityRole="button"
      onPress={(event) => {
        event.stopPropagation()
        if (childRow && onChildPress) {
          onChildPress(transcriptAgentId ?? UNPROVEN_SUBAGENT_ID)
        } else {
          onPress?.(agent.paneKey)
        }
      }}
      onLongPress={onLongPress}
      delayLongPress={400}
    >
      {content}
    </Pressable>
  ) : (
    content
  )
}

export const WorktreeAgentRow = memo(WorktreeAgentRowComponent)

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: 3
  },
  label: {
    flex: 1,
    fontSize: 11,
    color: colors.textMuted
  },
  labelUnvisited: {
    color: colors.textPrimary,
    fontWeight: '600'
  },
  time: {
    fontSize: 10,
    color: colors.textMuted
  }
}))
