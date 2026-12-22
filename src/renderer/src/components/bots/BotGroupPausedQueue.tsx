import { NativeChatComposerTrayStack } from '../native-chat/composer/tray/NativeChatComposerTrayStack'
import { NativeChatQueueHeader } from '../native-chat/queue/NativeChatQueueHeader'
import {
  pausedBotGroupQueues,
  resumeBotGroupQueues
} from '../../../../shared/bots/bot-group-paused-queues'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import type { BotGroupSession } from './BotGroupSessionReader'

/** The normal chat's Paused line for the whole room; the waiting posts stay in the transcript. */
export function BotGroupPausedQueue({
  members,
  sessions
}: {
  members: BotGroup['members']
  sessions: ReadonlyMap<string, BotGroupSession>
}): React.JSX.Element {
  const paused = pausedBotGroupQueues(members, (id) => sessions.get(id)?.queuedMessages)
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
