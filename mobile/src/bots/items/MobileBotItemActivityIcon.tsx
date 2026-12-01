// The muted line's icon in an item's Activity on the phone.
import {
  AlarmClock,
  AlarmClockOff,
  CircleCheck,
  CircleX,
  Hourglass,
  Link,
  Pencil,
  Play,
  Plus
} from 'lucide-react-native'
import type { BotItemActivityEntry } from '../../../../src/shared/bots/bot-item-activity'
import { BOT_ITEM_STATUSES } from '../../../../src/shared/bots/bot-items'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'

const ICON = 14

type LineEntry = Exclude<BotItemActivityEntry, { kind: 'comment' }>

export function MobileBotItemActivityIcon({ entry }: { entry: LineEntry }) {
  const colors = useMobileColors()
  if (entry.kind === 'worker') {
    if (entry.phase === 'started') {
      return <Play size={ICON} color={colors.textMuted} />
    }
    return entry.link.state === 'failed' || entry.link.state === 'stopped' ? (
      <CircleX size={ICON} color={colors.statusRed} />
    ) : (
      <CircleCheck size={ICON} color={colors.statusGreen} />
    )
  }
  const { event } = entry
  switch (event.kind) {
    case 'made':
      return <Plus size={ICON} color={colors.textMuted} />
    case 'edited':
      return <Pencil size={ICON} color={colors.textMuted} />
    case 'linked':
    case 'unlinked':
      return <Link size={ICON} color={colors.textMuted} />
    case 'wait_ended':
      return <Hourglass size={ICON} color={colors.textMuted} />
    case 'snoozed':
      return <AlarmClock size={ICON} color={colors.textMuted} />
    case 'unsnoozed':
      return <AlarmClockOff size={ICON} color={colors.textMuted} />
    case 'status': {
      const status = BOT_ITEM_STATUSES.find((value) => value === event.data.to)
      return status ? <MobileBotItemStatusIcon status={status} /> : null
    }
    case 'commented':
      return null
  }
}
