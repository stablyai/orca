import { ICON_STROKE } from '../../../ui/icon'
import { agentNoUpdateLabel } from '../../../../../src/shared/agent-status/presentation/agent-row-decay-state'
import { MobileForkMarkedName } from '../../../session/fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../../../session/fork/mobile-fork-marked-name'
import { memo, type ReactNode } from 'react'
import { Bell } from 'lucide-react-native'
import { listedAgentVerdict } from '../../../agents/agent-list-rows'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { RuntimeWorktreeAgentRow } from '../../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-directive'
import { Text } from '../../../ui/components/Text'
import { Pressable, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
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

export const AGENT_ROW_INDENT_PER_DEPTH = 16

type Props = {
  agent: RuntimeWorktreeAgentRow
  depth: number
  now: number
  // Use workspace’s unvisited signal for agent bold/foreground too, matching desktop.
  unvisited: boolean
  childRow?: AgentChildRowModel
  isReadOnly?: boolean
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
  onPress,
  onLongPress,
  trailing
}: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const dotState = childRow?.displayState ?? agentDotState(agent, now)
  // Visuals render only in transcript; row keeps surrounding prose and treats visual-only reply as empty.
  const reply = agent.lastAssistantMessage
  const label = agentDisplayLabel(
    reply
      ? { ...agent, lastAssistantMessage: withoutNativeChatVisualDirectiveLines(reply) }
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
    <View
      className="mt-0.5 flex-row items-center gap-1"
      style={{ paddingLeft: depth * AGENT_ROW_INDENT_PER_DEPTH }}
    >
      <AgentStateDot state={dotState} />
      {/* Use desktop-style agent identity logo instead of two-letter code. */}
      {!childRow && agent.agentType ? (
        <MobileAgentIcon agentId={agent.agentType} size={16} />
      ) : null}
      <Text
        variant="footnote"
        weight={unvisited ? 'semibold' : undefined}
        tone={unvisited ? 'foreground' : 'muted'}
        numberOfLines={1}
        className="flex-1"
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
          strokeWidth={ICON_STROKE}
          size={16}
          color={colors.warning}
          fill={colors.warning}
          accessibilityLabel={t('agents.list.unread', 'Unread')}
        />
      ) : null}
      {trailing}
      <Text variant="caption" tone="muted">
        {ts}
      </Text>
    </View>
  )
  return onPress ? (
    <Pressable
      disabled={isReadOnly}
      accessibilityRole="button"
      onPress={(event) => {
        event.stopPropagation()
        onPress(agent.paneKey)
      }}
      onLongPress={onLongPress}
      delayLongPress={400}
    >
      {({ pressed }) => <View className={pressed ? 'opacity-85' : undefined}>{content}</View>}
    </Pressable>
  ) : (
    content
  )
}

export const WorktreeAgentRow = memo(WorktreeAgentRowComponent)
