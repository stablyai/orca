import type { AgentSessionQueuePause } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type { StructuredAgentSessionHost } from '../structured-agent-session-host'

/** The chat's queue as a client reads it from history. */
export function queuedRigReads(host: () => StructuredAgentSessionHost, defaultSessionId: string) {
  async function page(sessionId: string) {
    const read = await host().history({ sessionId, direction: 'tail' })
    if (!read.ok) {
      throw new Error('history refused')
    }
    return read.page
  }

  async function drafts(
    sessionId = defaultSessionId
  ): Promise<{ messageId: string; state: string; paused?: true }[]> {
    return ((await page(sessionId)).queuedMessages ?? []).map(({ messageId, state, paused }) => ({
      messageId,
      state,
      ...(paused ? { paused } : {})
    }))
  }

  async function queuePause(sessionId = defaultSessionId): Promise<AgentSessionQueuePause | null> {
    return (await page(sessionId)).queuePause ?? null
  }

  return { drafts, queuePause }
}
