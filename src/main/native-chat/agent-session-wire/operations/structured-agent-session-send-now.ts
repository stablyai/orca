import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'

/** Send now on a waiting message. In the chat's lane, so a Stop cannot land halfway through. */
export function sendStructuredAgentSessionMessageNow(
  context: Pick<StructuredAgentSessionMutationContext, 'serialize' | 'sessions' | 'deps'>,
  sessionId: string,
  clientMessageId: string
): Promise<{ sent: boolean }> {
  return context.serialize(sessionId, async () => {
    const session = context.sessions.get(sessionId)
    const child = session?.child
    if (!child || child.phase !== 'ready' || child.close) {
      return { sent: false }
    }
    const sent =
      (await context.deps.adapter.deliverNow?.send({
        sessionId,
        clientMessageId,
        fence: child.fence
      })) ?? false
    session.workChanged?.()
    return { sent }
  })
}
