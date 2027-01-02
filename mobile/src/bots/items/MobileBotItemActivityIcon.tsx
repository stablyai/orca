import { View } from 'react-native'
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
import { agentTypeToIconAgent } from '#shared/agent-status/presentation/agent-type-icon-agent'
import { useMobileAgentTypeLabel } from '../../agents/use-mobile-tui-agent-label'
import type { BotItemActivityEntry } from '#shared/bots/items/bot-item-activity'
import { BOT_ITEM_STATUSES } from '#shared/bots/items/bot-items'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'

type LineEntry = Exclude<BotItemActivityEntry, { kind: 'comment' }>

export function MobileBotItemActivityIcon({ entry, size }: { entry: LineEntry; size: number }) {
  const colors = useMobileColors()
  const workerAgent =
    entry.kind === 'worker' && entry.phase === 'started'
      ? agentTypeToIconAgent(entry.link.agent)
      : null
  const workerAgentLabel = useMobileAgentTypeLabel(workerAgent)
  if (entry.kind === 'worker') {
    if (entry.phase === 'started') {
      return workerAgent ? (
        <View accessible accessibilityRole="image" accessibilityLabel={workerAgentLabel}>
          <MobileAgentIcon agentId={workerAgent} size={size} />
        </View>
      ) : (
        <Play size={size} color={colors.textMuted} />
      )
    }
    return entry.link.state === 'failed' || entry.link.state === 'stopped' ? (
      <CircleX size={size} color={colors.statusRed} />
    ) : (
      <CircleCheck size={size} color={colors.statusGreen} />
    )
  }
  const { event } = entry
  switch (event.kind) {
    case 'made':
      return <Plus size={size} color={colors.textMuted} />
    case 'edited':
      return <Pencil size={size} color={colors.textMuted} />
    case 'linked':
      return <Link size={size} color={colors.textMuted} />
    case 'wait_ended':
      return <Hourglass size={size} color={colors.textMuted} />
    case 'snoozed':
      return <AlarmClock size={size} color={colors.textMuted} />
    case 'unsnoozed':
      return <AlarmClockOff size={size} color={colors.textMuted} />
    case 'status': {
      const status = BOT_ITEM_STATUSES.find((value) => value === event.data.to)
      return status ? <MobileBotItemStatusIcon status={status} /> : null
    }
    case 'commented':
      return null
  }
}
