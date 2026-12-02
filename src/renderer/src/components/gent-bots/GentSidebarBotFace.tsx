// A bot's picture in Orca's sidebar (its row, or the folded Bots bar): its Gent face, acting out the bot's state and turning to the pointer on hover.
import type { BotOnHost } from '@/lib/bot-hosts'
import type { Bot } from '../../../../shared/bot-types'
import { GentBotFace } from './GentBotFace'
import { useGentBotShape } from './gent-bot-faces'
import { useGentBotShapeState } from './use-gent-bot-shape-state'
import './gent-bots.css'

export function GentSidebarBotFace({
  bot,
  workspaceId,
  unread,
  hoverRow = '.group\\/bot-row',
  className
}: {
  bot: Pick<Bot, 'id' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit' | 'paused'> & BotOnHost
  workspaceId: string
  unread: boolean
  /** What the pointer hovers to turn the face: the row by default, the face's own button in the folded bar. */
  hoverRow?: string
  className?: string
}): React.JSX.Element {
  const state = useGentBotShapeState(workspaceId, {
    shape: useGentBotShape(bot) !== null,
    unread,
    quiet: bot.paused
  })
  return <GentBotFace bot={bot} state={state} hoverRow={hoverRow} className={className} />
}
