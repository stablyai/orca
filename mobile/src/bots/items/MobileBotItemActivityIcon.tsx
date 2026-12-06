import {
  AlarmClock,
  AlarmClockOff,
  Hourglass,
  CircleCheck,
  CircleX,
  Link,
  Pencil,
  Play,
  Plus
} from 'lucide-react-native'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { agentTypeToIconAgent } from '../../../../src/shared/agent-status/presentation/agent-type-icon-agent'
import { formatAgentTypeLabel } from '../../../../src/shared/agent-status/presentation/agent-type-label'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/bot-item-activity'
import { BOT_ITEM_STATUSES } from '../../../../src/shared/bots/bot-items'
import { Icon } from '../../ui/icon'
import { View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'

type LineEntry = Exclude<BotItemActivityEntry, { kind: 'comment' }>

export function MobileBotItemActivityIcon({ entry, size }: { entry: LineEntry; size: 16 | 20 }) {
  const colors = useUiColors()
  const muted = colors.mutedForeground
  if (entry.kind === 'worker') {
    if (entry.phase === 'started') {
      const agent = agentTypeToIconAgent(entry.link.agent)
      return agent ? (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={
            agent === 'dsb' ? formatAgentTypeLabel(agent) : TUI_AGENT_DISPLAY_NAMES[agent]
          }
        >
          <MobileAgentIcon agentId={agent} size={size} />
        </View>
      ) : (
        <Icon icon={Play} size={size} color={muted} />
      )
    }
    return entry.link.state === 'failed' || entry.link.state === 'stopped' ? (
      <Icon icon={CircleX} size={size} color={colors.dangerText} />
    ) : (
      <Icon icon={CircleCheck} size={size} color={colors.successText} />
    )
  }
  const { event } = entry
  switch (event.kind) {
    case 'made':
      return <Icon icon={Plus} size={size} color={muted} />
    case 'edited':
      return <Icon icon={Pencil} size={size} color={muted} />
    case 'linked':
      return <Icon icon={Link} size={size} color={muted} />
    case 'wait_ended':
      return <Icon icon={Hourglass} size={size} color={muted} />
    case 'snoozed':
      return <Icon icon={AlarmClock} size={size} color={muted} />
    case 'unsnoozed':
      return <Icon icon={AlarmClockOff} size={size} color={muted} />
    case 'status': {
      const status = BOT_ITEM_STATUSES.find((value) => value === event.data.to)
      return status ? <MobileBotItemStatusIcon status={status} /> : null
    }
    case 'commented':
      return null
  }
}
