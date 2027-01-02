import type { AcpSessionSteering } from '../acp-dialects/acp-steering-dialect'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { reportAcpSteeringConfirmed } from '../timeline/acp-session-event-routing'

/** Asks an agent whose initialize says nothing about steering; undefined when there is nothing to ask. */
export function askAcpSteering({
  spec,
  connection
}: Pick<AcpStructuredChild, 'spec' | 'connection'>): Promise<boolean> | undefined {
  const steering = spec.dialect.sessionSteering
  if (!steering || !('probe' in steering)) {
    return undefined
  }
  // A write to an ended agent would close the connection its output arrives on.
  return connection.kept?.agentExited ? Promise.resolve(false) : steering.probe(connection)
}

/** Steering the agent's initialize announced, or the question put to one that must be asked. A kept
 *  agent is asked only once its output flows. */
export function startAcpSteering(
  child: Pick<AcpStructuredChild, 'spec' | 'connection'>,
  initialized: InitializeResponse
): { announced?: AcpSessionSteering; asked?: Promise<boolean> } {
  const steering = child.spec.dialect.sessionSteering
  return steering && 'supported' in steering
    ? { announced: steering.supported(initialized) ? steering : undefined }
    : { asked: child.connection.kept ? undefined : askAcpSteering(child) }
}

/** Settles an asked agent's steering once it answers, and tells the chat when it steers. */
export async function settleAcpSteering(
  child: AcpStructuredChild,
  asked: Promise<boolean> | undefined,
  onEvent: AcpStructuredSessionAdapterDeps['onEvent']
): Promise<void> {
  if (!asked) {
    return
  }
  const supported = await asked.catch(() => false)
  const protocol = child.spec.dialect.sessionSteering
  if (!child.turns || !child.lane || child.journalClosed !== null) {
    return
  }
  const { providerSessionId: sessionId } = child.lane.translator
  child.turns.settleSteering(supported && protocol ? { sessionId, protocol } : undefined)
  if (supported) {
    reportAcpSteeringConfirmed(child, onEvent)
  }
}
