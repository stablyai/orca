import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { PiRpcSession } from './rpc-session'

const PI_SEND_NOW_SETTLE_MS = 5_000

/** A queued prompt Pi can be made to read now: its run is aborted, so this ends the current step. */
export function piDeliverNowOf(
  sessions: ReadonlyMap<string, PiRpcSession>
): NonNullable<StructuredAgentSessionAdapter['deliverNow']> {
  const open = (id: string): PiRpcSession | undefined => {
    const session = sessions.get(id)
    const busy = session?.turns.working && !session.turns.compaction.running
    return busy && !session.connection.closed ? session : undefined
  }
  return {
    waiting: (id) =>
      new Set(
        open(id)
          ?.turns.delivery.unread()
          .map((prompt) => prompt.id)
      ),
    send: async ({ sessionId, clientMessageId }) => {
      const session = open(sessionId)
      return session ? sendPiMessageNow(session, clientMessageId) : false
    }
  }
}

/** `clear_queue` returns only what Pi has not read, so nothing is written twice. */
async function sendPiMessageNow(session: PiRpcSession, clientMessageId: string): Promise<boolean> {
  const { connection, turns } = session
  // Read before the request: a sign-in retry can add a prompt while it is pending.
  const unread = turns.delivery.unread()
  if (!unread.some((prompt) => prompt.id === clientMessageId)) {
    return false
  }
  const cleared = (await connection.request('clear_queue', {}, { timeoutMs: 2_000 })) as {
    steering?: unknown[]
    followUp?: unknown[]
  }
  const count = (cleared.steering?.length ?? 0) + (cleared.followUp?.length ?? 0)
  // Pi reads its queue oldest first, so what it handed back is the newest of what is unread.
  const returned = count > 0 ? unread.slice(-count) : []
  const target = returned.find((prompt) => prompt.id === clientMessageId)
  // Pi no longer holds these, so from here every one is written again or settled. One added since
  // is still in Pi's queue, ahead of them, and the abort reads it.
  turns.delivery.requeue(returned.map((prompt) => prompt.id))
  let aborted = false
  if (target) {
    turns.stop()
    session.dialogs.cancelAll()
    try {
      await connection.request('abort', {}, { timeoutMs: 2_000 })
      await turnClosed(session)
      aborted = true
    } catch {
      // The run goes on, so all of them queue again in their old order.
    }
  }
  const ordered = aborted ? [target!, ...returned.filter((prompt) => prompt !== target)] : returned
  turns.delivery.requeue(ordered.map((prompt) => prompt.id))
  let sent = aborted
  for (const prompt of ordered) {
    const { type: _type, streamingBehavior: _behavior, ...params } = prompt.frame
    const first = aborted && prompt === target
    const behavior = first ? {} : { streamingBehavior: 'steer' }
    try {
      await connection.request('prompt', { ...params, ...behavior }, { timeoutMs: 10_000 })
    } catch (error) {
      turns.delivery.abandon(prompt.id, error)
      sent &&= !first
    }
  }
  return sent
}

/** The next run opens its own turn only once the aborted one has closed. */
async function turnClosed(session: PiRpcSession): Promise<void> {
  const deadline = Date.now() + PI_SEND_NOW_SETTLE_MS
  while (session.turns.working && !session.connection.closed && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}
