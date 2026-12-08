import { useState } from 'react'
import { ChevronDown, Goal, Pause, Play, Trash2 } from 'lucide-react-native'
import {
  agentSessionThreadGoalElapsedSeconds,
  agentSessionThreadGoalOfferedStatusChange
} from '../../../../../../src/shared/agent-session/thread-goals/agent-session-thread-goal'
import {
  agentSessionThreadGoalStatusLabel,
  formatAgentSessionThreadGoalElapsed,
  type AgentSessionThreadGoalStatusLabel
} from '../../../../../../src/shared/agent-session/view/agent-session-thread-goal-presentation'
import { useNow } from '../../../../hooks/use-now'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobilePendingControl } from '../../../../components/controls/use-mobile-pending-control'
import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, MotionSurface, Pressable, ScrollView, View } from '../../../../ui/primitives'
import { pressFillStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { DOCK_TAB_CLASS } from '../mobile-native-chat-dock-classes'
import type { MobileStructuredThreadGoal } from './use-mobile-structured-thread-goal'

type Translate = ReturnType<typeof useMobileTranslation>

function statusText(label: AgentSessionThreadGoalStatusLabel, t: Translate): string {
  switch (label) {
    case 'pursuing':
      return t('chat.goal.pursuing', 'Pursuing goal')
    case 'set':
      return t('chat.goal.set', 'Goal set')
    case 'paused':
      return t('chat.goal.paused', 'Paused goal')
    case 'blocked':
      return t('chat.goal.blocked', 'Goal blocked')
    case 'limited':
      return t('chat.goal.limited', 'Goal limited')
  }
}

/** The chat's goal on the composer's top edge: one line that expands in place to the full objective and its controls. */
export function MobileNativeChatThreadGoalStrip({
  threadGoal
}: {
  threadGoal: MobileStructuredThreadGoal
}): React.JSX.Element | null {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [expanded, setExpanded] = useState(false)
  const { pending, run } = useMobilePendingControl<'status' | 'clear'>()
  const { goal, runningTurn, changes, locked } = threadGoal
  const now = useNow(1_000, goal?.status === 'active' && runningTurn !== null)
  const label = goal ? agentSessionThreadGoalStatusLabel(goal.status, runningTurn !== null) : null
  if (!goal || label === null) {
    return null
  }
  const status = statusText(label, t)
  const checks = goal.checks
    ? t('chat.goal.checks', '{{count}} checks', {
        count: goal.checks,
        defaultValue_one: '{{count}} check'
      })
    : null
  // Goal times are host-stamped; read them on the host's clock.
  const elapsed = formatAgentSessionThreadGoalElapsed(
    agentSessionThreadGoalElapsedSeconds(goal, now - threadGoal.hostClockOffsetMs, runningTurn)
  )
  const statusChange =
    changes === null
      ? null
      : agentSessionThreadGoalOfferedStatusChange(goal.status, {
          hostChanges: changes === 'host',
          agentResumes: threadGoal.agentResumes
        })
  const toggleLabel = expanded
    ? t('chat.goal.collapse', 'Hide full goal')
    : t('chat.goal.expand', 'Show full goal')
  const toggle = (): void => setExpanded(!expanded)
  const chevron = (
    <View className={cn('size-8 items-center justify-center', expanded && 'rotate-180')}>
      <Icon icon={ChevronDown} size={16} color={colors.mutedForeground} />
    </View>
  )
  return (
    <View className={DOCK_TAB_CLASS} testID="thread-goal-strip">
      {expanded ? (
        <>
          <View className="flex-row items-start gap-2 pr-1 pl-3">
            <View className="pt-2">
              <Icon icon={Goal} size={16} color={colors.mutedForeground} />
            </View>
            <ScrollView className="max-h-40 flex-1" nestedScrollEnabled>
              <Text variant="caption" tone="muted" className="pt-2 pb-1">
                <Text variant="caption" weight="semibold">
                  {status}
                </Text>{' '}
                {goal.objective}
                <Text variant="caption" tone="muted" className="tabular-nums">
                  {` · ${elapsed}${checks ? ` · ${checks}` : ''}`}
                </Text>
                {goal.lastCheck
                  ? `\n\n${t('chat.goal.last-check', 'Last goal check')}\n${goal.lastCheck}`
                  : null}
              </Text>
            </ScrollView>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={toggleLabel}
              accessibilityState={{ expanded }}
              hitSlop={4}
              onPress={toggle}
            >
              {({ pressed }) => (
                <MotionSurface
                  className="rounded-full"
                  style={pressFillStyle(pressed, colors.fillPressed)}
                >
                  {chevron}
                </MotionSurface>
              )}
            </Pressable>
          </View>
          {changes !== null ? (
            // On the objective's text edge: 12 + 16 icon + 8.
            <View className="flex-row flex-wrap gap-2 pt-0.5 pb-2 pl-9">
              {statusChange !== null ? (
                <Button
                  label={
                    statusChange === 'paused'
                      ? t('chat.goal.pause', 'Pause')
                      : t('chat.goal.resume', 'Resume')
                  }
                  icon={statusChange === 'paused' ? Pause : Play}
                  variant="secondary"
                  size="sm"
                  loading={pending === 'status'}
                  disabled={changes === 'agent' ? threadGoal.clearLocked : locked}
                  onPress={() =>
                    void run('status', () =>
                      threadGoal.change({ kind: 'status', status: statusChange })
                    )
                  }
                />
              ) : null}
              <Button
                label={t('chat.goal.clear', 'Clear goal')}
                icon={Trash2}
                variant="destructive"
                size="sm"
                loading={pending === 'clear'}
                disabled={threadGoal.clearLocked}
                onPress={() => void run('clear', () => threadGoal.change({ kind: 'clear' }))}
              />
            </View>
          ) : null}
        </>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${status} ${goal.objective}, ${elapsed}${checks ? `, ${checks}` : ''}`}
          accessibilityHint={toggleLabel}
          accessibilityState={{ expanded }}
          onPress={toggle}
        >
          {({ pressed }) => (
            <MotionSurface
              className="min-h-9 flex-row items-center gap-2 pr-1 pl-3"
              style={pressFillStyle(pressed, colors.fillPressed)}
            >
              <Icon icon={Goal} size={16} color={colors.mutedForeground} />
              <Text
                variant="caption"
                tone="muted"
                numberOfLines={1}
                ellipsizeMode="tail"
                className="min-w-0 flex-1"
              >
                <Text variant="caption" weight="semibold">
                  {status}
                </Text>{' '}
                {goal.objective}
              </Text>
              <Text variant="caption" tone="muted" className="tabular-nums">
                {checks ? `${elapsed} · ${checks}` : elapsed}
              </Text>
              {chevron}
            </MotionSurface>
          )}
        </Pressable>
      )}
    </View>
  )
}
