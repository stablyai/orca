import { NativeChatComposerTrayStack } from '../native-chat/composer/tray/NativeChatComposerTrayStack'
import { NativeChatQueueHeader } from '../native-chat/queue/NativeChatQueueHeader'
import {
  pausedBotGroupQueues,
  resumeBotGroupQueues
} from '../../../../shared/bots/bot-group-paused-queues'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotGroupSession } from './BotGroupSessionReader'

/** The normal chat's Paused line for the whole room; the waiting posts stay in the transcript. */
export function BotGroupPausedQueue({
  members,
  bots,
  sessions
}: {
  members: BotGroup['members']
  /** The room's members on its host, to name the one whose Resume fails. */
  bots: readonly Pick<Bot, 'id' | 'name'>[]
  sessions: ReadonlyMap<string, BotGroupSession>
}): React.JSX.Element {
  const paused = pausedBotGroupQueues(members, ({ botId, sessionId }) => {
    const queue = sessions.get(sessionId)?.queuedMessages
    const name = bots.find((bot) => bot.id === botId)?.name
    return queue && { ...queue, resume: () => queue.resume(name) }
  })
  return (
    <NativeChatComposerTrayStack>
      {paused.length > 0 ? (
        <div data-composer-tray-row="" className="@container">
          <NativeChatQueueHeader
            pause
            queuePending={paused.some((queue) => queue.queuePending === 'resume') ? 'resume' : null}
            onResume={() => void resumeBotGroupQueues(paused)}
          />
        </div>
      ) : null}
    </NativeChatComposerTrayStack>
  )
}
