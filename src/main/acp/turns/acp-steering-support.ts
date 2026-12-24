import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpSessionSteering } from '../acp-dialects/acp-steering-dialect'
import type { InitializeResponse } from '../generated/acp-protocol.generated'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'

/** The dialect's steering when the opened agent has it; a kept one is probed once its output flows. */
export async function confirmedAcpSteering(
  connection: Pick<AcpStructuredConnection, 'kept' | 'probeSteerSession'>,
  { sessionSteering: steering }: Pick<AcpDialect, 'sessionSteering'>,
  initialized: InitializeResponse
): Promise<AcpSessionSteering | undefined> {
  const confirmed =
    steering &&
    ('supported' in steering
      ? steering.supported(initialized)
      : !connection.kept && (await steering.probe(connection)))
  return confirmed ? steering : undefined
}

/** Resolves true when a kept agent, its output now flowing, turned out to steer. */
export async function adoptKeptAcpSteering(child: AcpStructuredChild): Promise<boolean> {
  const steering = child.spec.dialect.sessionSteering
  // A write to an ended agent would close the connection its output arrives on.
  if (!steering || !('probe' in steering) || child.connection.kept?.agentExited) {
    return false
  }
  const supported = await steering.probe(child.connection)
  if (!supported || !child.turns || !child.lane || child.journalClosed !== null) {
    return false
  }
  child.turns.adoptSteering({
    sessionId: child.lane.translator.providerSessionId,
    protocol: steering
  })
  return true
}
