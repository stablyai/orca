import { Bell } from 'lucide-react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { Text } from '../../../ui/components/Text'
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../ui/glyphs'
import { ICON_STROKE, Icon } from '../../../ui/icon'
import { PRESS_OPACITY } from '../../../ui/motion'
import { Pressable, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import type { AgentListStatus as AgentDotState } from '../../../../../src/shared/agent-status/presentation/agent-list-status'
import { AgentStateDot } from '../../../agents/presentation/AgentStateDot'
import { AGENT_ROW_INDENT_PER_DEPTH } from './WorktreeAgentRow'

const PRESSED = { opacity: PRESS_OPACITY }

// Grow the 16 pt controls toward 44 pt downward only: later siblings win hit tests, so top slop would steal taps from the row above.
const CHILD_TOGGLE_HIT_SLOP = { top: 0, bottom: 14, left: 8, right: 8 } as const
const IDLE_GROUP_HIT_SLOP = { top: 0, bottom: 14 } as const

type ChildToggleProps = {
  count: number
  expanded: boolean
  // Shown beside the collapsed count so hidden sub-agent work stays visible.
  signalState?: AgentDotState
  /** A hidden descendant the desktop holds unread. */
  unread?: boolean
  onToggle: () => void
}

export function WorktreeAgentChildToggle({
  count,
  expanded,
  signalState,
  unread,
  onToggle
}: ChildToggleProps) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const label = expanded
    ? count === 1
      ? t('components.worktreeAgentList.hideChildAgents_one', 'Hide {{count}} child agent', {
          count
        })
      : t('components.worktreeAgentList.hideChildAgents_other', 'Hide {{count}} child agents', {
          count
        })
    : count === 1
      ? t('components.worktreeAgentList.showChildAgents_one', 'Show {{count}} child agent', {
          count
        })
      : t('components.worktreeAgentList.showChildAgents_other', 'Show {{count}} child agents', {
          count
        })
  return (
    <Pressable
      className="h-4 flex-row items-center gap-0.5"
      style={({ pressed }) => (pressed ? PRESSED : undefined)}
      hitSlop={CHILD_TOGGLE_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={
        !expanded && unread ? `${label}, ${t('agents.list.unread', 'Unread')}` : label
      }
      accessibilityState={{ expanded }}
      onPress={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      {expanded ? null : (
        <>
          {signalState ? <AgentStateDot state={signalState} /> : null}
          {unread ? (
            <Bell
              strokeWidth={ICON_STROKE}
              size={16}
              color={colors.warning}
              fill={colors.warning}
            />
          ) : null}
          <Text variant="caption" tone="muted" className="tabular-nums">
            +{count}
          </Text>
        </>
      )}
      <Icon
        icon={expanded ? ChevronDownGlyph : ChevronRightGlyph}
        size={16}
        color={colors.mutedForeground}
      />
    </Pressable>
  )
}

type IdleGroupProps = {
  count: number
  depth: number
  expanded: boolean
  /** An idle child (or its descendant) the collapsed group hides is unread on the desktop. */
  unread?: boolean
  onToggle: () => void
}

/** Idle children fold behind one quiet row so held-but-idle sub-agents don't crowd live work. */
export function WorktreeAgentIdleGroupRow({
  count,
  depth,
  expanded,
  unread,
  onToggle
}: IdleGroupProps) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  return (
    <Pressable
      className="mt-0.5 flex-row items-center gap-1 self-start"
      style={({ pressed }) => ({
        paddingLeft: depth * AGENT_ROW_INDENT_PER_DEPTH,
        ...(pressed ? PRESSED : null)
      })}
      hitSlop={IDLE_GROUP_HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={
        expanded
          ? t('components.worktreeAgentList.hideIdleChildren', 'Hide {{count}} idle child agents', {
              count
            })
          : [
              t(
                'components.worktreeAgentList.showIdleChildren',
                'Show {{count}} idle child agents',
                {
                  count
                }
              ),
              unread ? t('agents.list.unread', 'Unread') : null
            ]
              .filter(Boolean)
              .join(', ')
      }
      accessibilityState={{ expanded }}
      onPress={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      {/* Group header is meta, not an agent: dim it so it doesn't read as another row. */}
      <View className="opacity-60">
        <AgentStateDot state="idle" />
      </View>
      <Text variant="footnote" tone="muted" numberOfLines={1} className="opacity-80">
        {t('components.worktreeAgentList.idleChildCount', '{{count}} idle', { count })}
      </Text>
      {!expanded && unread ? (
        <Bell strokeWidth={ICON_STROKE} size={16} color={colors.warning} fill={colors.warning} />
      ) : null}
      <Icon
        icon={expanded ? ChevronDownGlyph : ChevronRightGlyph}
        size={16}
        color={colors.mutedForeground}
      />
    </Pressable>
  )
}
