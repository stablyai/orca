import { BotFace, type BotFaceState } from '../../bots/avatars/BotFace'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { MobileBotFaceStack } from '../../bots/avatars/MobileBotFaceStack'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HomeBotRow } from './home-bot-row-views'

/** What a bot's face says at a glance: it asks you something (it has a Needs you line), it works, it
 *  finished, it sleeps. A room asks when one of its members' chats does. */
export function botFaceState(
  row: HomeBotRow,
  askingBotIds: ReadonlySet<string>,
  /** Its count says it asks, where the asks themselves aren't read. */
  counted = false
): BotFaceState {
  if (counted) {
    return 'ask'
  }
  if (row.kind === 'bot' ? askingBotIds.has(row.bot.id) : row.dot === 'permission') {
    return 'ask'
  }
  if (row.dot === 'working') {
    return 'work'
  }
  if (row.offline || (row.kind === 'bot' && row.bot.paused)) {
    return 'asleep'
  }
  return row.unread ? 'new' : 'idle'
}

/** `BotFace` for a Home row: a bot's picture, a shared agent's, or a room's stacked faces. */
export function MobileHomeBotFace(props: {
  row: HomeBotRow
  state: BotFaceState
  size: 'strip' | 'row'
  stopped?: boolean
  surface?: string
}) {
  const colors = useMobileColors()
  const { row } = props
  return (
    <BotFace state={props.state} size={props.size} stopped={props.stopped} surface={props.surface}>
      {(size) =>
        row.kind === 'group' ? (
          <MobileBotFaceStack
            group={row.group}
            hostKey={row.computerKey}
            faces={row.faces}
            slot={size}
            ringColor={props.surface ?? colors.groupedPage}
          />
        ) : (
          <MobileBotAvatar
            avatar={
              row.kind === 'bot' ? mobileBotAvatarSource(row.bot, row.computerKey) : row.avatar
            }
            size={size}
            circular
          />
        )
      }
    </BotFace>
  )
}
