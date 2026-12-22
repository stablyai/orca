import { Play, Reply, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { BotGroupTurn } from '../../../../shared/bots/bot-group'
import { NativeChatPendingIcon } from '../native-chat/queue/NativeChatPendingIcon'

/** The buttons at a room turn's line end; Resume and Stop only while they would do something. */
export function BotGroupTurnControls({
  turn,
  resuming,
  onResume,
  onStop,
  onReply
}: {
  turn: Pick<BotGroupTurn, 'botId' | 'botName'>
  resuming: boolean
  /** Sends everything the member's paused queue holds, in order. */
  onResume?: () => void
  onStop?: (botId: string) => void
  onReply: (botId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {onResume ? (
        <Button variant="chat-tool" size="xs" disabled={resuming} onClick={onResume}>
          <NativeChatPendingIcon pending={resuming} className="size-3">
            <Play className="size-3" />
          </NativeChatPendingIcon>
          {t('components.native-chat.queuedMessages.resume', 'Resume')}
        </Button>
      ) : null}
      {onStop ? (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t('bots.groups.stopValue', 'Stop {{value0}}', { value0: turn.botName })}
          onClick={() => onStop(turn.botId)}
        >
          <Square className="size-3" />
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={t('bots.groups.replyToValue', 'Reply to {{value0}}', { value0: turn.botName })}
        onClick={() => onReply(turn.botId)}
      >
        <Reply className="size-3.5" />
      </Button>
    </>
  )
}
