import { Bell } from 'lucide-react-native'
import type { RuntimeWorktreeAgentRow } from '../../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import { Text } from '../../../ui/components/Text'
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../ui/glyphs'
import { ICON_STROKE, Icon } from '../../../ui/icon'
import { PRESS_OPACITY } from '../../../ui/motion'
import { cn, Pressable, View } from '../../../ui/primitives'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { agentDotState } from '../agent-row-display'
import { AgentStateDot } from '../../../agents/presentation/AgentStateDot'
import { MobileAgentIcon } from '../../../components/icons/MobileAgentIcon'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'

const PRESSED = { opacity: PRESS_OPACITY }

const MAX_VISIBLE_AGENTS = 3

type Props = {
  agents: RuntimeWorktreeAgentRow[]
  expanded: boolean
  unread: boolean
  now: number
  onToggle: () => void
}

export function WorktreeAgentSummary({ agents, expanded, unread, now, onToggle }: Props) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const visibleAgents = agents.slice(0, MAX_VISIBLE_AGENTS)
  const hiddenCount = agents.length - visibleAgents.length
  const subject = `${agents.length} agents`

  return (
    <Pressable
      className={cn(
        'min-h-6 flex-row items-center gap-1 rounded-md px-1',
        !expanded && 'border border-separator bg-fill'
      )}
      style={({ pressed }) => (pressed ? PRESSED : undefined)}
      accessibilityRole="button"
      accessibilityLabel={[
        `${expanded ? 'Collapse' : 'Expand'} ${subject}`,
        unread ? t('agents.list.unread', 'Unread') : null
      ]
        .filter(Boolean)
        .join(', ')}
      accessibilityState={{ expanded }}
      onPress={(event) => {
        event.stopPropagation()
        onToggle()
      }}
    >
      {expanded ? (
        <Text variant="footnote" weight="medium" tone="muted" className="flex-1 pl-1">
          {subject}
        </Text>
      ) : (
        <View className="min-w-0 flex-1 flex-row items-center gap-1">
          {visibleAgents.map((agent) => (
            <View
              key={agent.paneKey}
              className="h-5 flex-row items-center gap-0.5 rounded-full bg-card px-1"
            >
              <AgentStateDot state={agentDotState(agent, now)} />
              {agent.agentType ? <MobileAgentIcon agentId={agent.agentType} size={16} /> : null}
            </View>
          ))}
          {hiddenCount > 0 ? (
            <Text variant="caption" tone="muted">
              +{hiddenCount}
            </Text>
          ) : null}
        </View>
      )}
      {unread ? (
        <Bell
          strokeWidth={ICON_STROKE}
          size={16}
          color={colors.warning}
          fill={colors.warning}
          accessibilityLabel={t('agents.list.unread', 'Unread')}
        />
      ) : null}
      <Icon
        icon={expanded ? ChevronDownGlyph : ChevronRightGlyph}
        size={16}
        color={colors.mutedForeground}
      />
    </Pressable>
  )
}
