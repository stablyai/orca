import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStaleModelRecycle } from './acp-message-execution-options'
import { assertAcpRunNotEnding, undeliveredAcpDispatch } from './acp-dispatch-rejection'

/** An agent that lost its session would reopen it by itself, without the chat's instructions; a
 *  new child reopens it with them, and this message goes to that one. When the agent can't say
 *  whether it did, nothing was written yet, so the message is returned as not delivered. */
export async function assertAcpSessionAttached(
  session: AcpStructuredSession,
  recycle: Pick<AcpStaleModelRecycle, 'claim'> | undefined,
  isCurrent: () => boolean,
  signal?: AbortSignal
): Promise<void> {
  const { sessionAttached } = session.spec.dialect
  if (!sessionAttached || !recycle || session.turns.running) {
    return
  }
  const readAttached = async (): Promise<boolean> => {
    const attached = await sessionAttached(
      (method, params) => session.connection.requestExtension(method, params),
      session.lane.translator.providerSessionId
    )
    if (attached) {
      await session.connection.readSessionHost?.()
    }
    return attached
  }
  const attached = await waitForPromiseWithSignal(readAttached(), signal).catch(
    (error: unknown) => {
      signal?.throwIfAborted()
      assertAcpRunNotEnding(session)
      throw new StructuredAgentSessionInputNotAdmitted(undeliveredAcpDispatch(session, error))
    }
  )
  if (!attached && isCurrent()) {
    if (recycle.claim()) {
      throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
    }
    throw new StructuredAgentSessionInputNotAdmitted(
      undeliveredAcpDispatch(
        session,
        new Error('the agent session is no longer attached and cannot be recycled again')
      )
    )
  }
}
