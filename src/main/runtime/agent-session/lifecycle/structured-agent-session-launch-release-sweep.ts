// After the launch continues what the last run cut, what a restart alone held in other chats goes
// too: the person's queued messages, in their order. Only the writer's release decides each chat;
// the candidate read just spares opening chats it would refuse.

import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { liftStructuredQueueRestartHold } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-pause'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import { releasedOpenAwakeRecord } from '../../orchestration/mailbox/structured-pointer/restored-mail-admission'

/** Each open runs open recovery; three at a time share the startup. */
const RELEASE_CONCURRENCY = 3

export async function releaseRestartHeldQueuesAtLaunch(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'conversation' | 'wakeQueuedMessages'>,
  /** Chats this launch continued or tried to, cut chats left to the person, and kept agents. */
  skip: ReadonlySet<string>
): Promise<void> {
  const read = await host.deps.journalDatabase.readers.database({
    kind: 'restart-release-candidates',
    now: Date.now()
  })
  if (read.kind !== 'restart-release-candidates') {
    return
  }
  // Read again once a chat opens: the setting, the bot or the workspace may have changed meanwhile.
  const eligible = (sessionId: string) =>
    host.deps.resumeWorkOnRestart?.(sessionId) === true &&
    releasedOpenAwakeRecord(host, sessionId) !== null
  const chats = read.sessionIds.filter((sessionId) => !skip.has(sessionId) && eligible(sessionId))
  await mapWithConcurrency(chats, RELEASE_CONCURRENCY, async (sessionId) => {
    try {
      const { journal } = await host.conversation(sessionId)
      const fence = host.deps.store.getConversation(sessionId)?.currentFence
      if (fence === undefined || !eligible(sessionId)) {
        return
      }
      await liftStructuredQueueRestartHold(journal, fence, { automatic: true })
      await host.wakeQueuedMessages.andDeliver(sessionId)
    } catch (error) {
      console.warn('[agent-session] releasing a queue a restart held failed', { sessionId, error })
    }
  })
}
