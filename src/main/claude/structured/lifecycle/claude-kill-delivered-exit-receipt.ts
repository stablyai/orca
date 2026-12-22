import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeStructuredSessionEvent } from './claude-structured-session-event'
import { AgentSessionAcquisitionRootExitObservedError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'

export function isKillDeliveredExitReceipt(
  receipt: Error | undefined
): receipt is AgentSessionAcquisitionRootExitObservedError {
  return (
    receipt instanceof AgentSessionAcquisitionRootExitObservedError &&
    receipt.deathEvidenceKind === 'kill-delivered'
  )
}

export function claudeCloseTreeExited(
  connection: ClaudeStreamJsonConnection,
  connectionClosed: boolean,
  rootExitVerdict: Error | undefined
): boolean {
  const verdict = connection.exitVerdict
  return (
    connectionClosed &&
    !rootExitVerdict &&
    !connection.handedOff &&
    !verdict.outcomeLost &&
    !verdict.killDelivered &&
    verdict.root === 'exited' &&
    verdict.tree === 'exited'
  )
}

export function claudeCloseEndedEvent(
  sessionId: string,
  session: ClaudeSession,
  rootExitVerdict: Error | undefined,
  treeExited: boolean,
  observedAt: number
): ClaudeStructuredSessionEvent {
  return {
    type: 'ended',
    sessionId,
    reason: 'claude session closed',
    cause: 'requested-close',
    ...(isKillDeliveredExitReceipt(rootExitVerdict)
      ? { deathEvidenceKind: 'kill-delivered' as const }
      : {}),
    ...(session.connection.exitVerdict.outcomeLost ? { outcomeLost: true as const } : {}),
    ...(treeExited ? { treeExited: true as const } : {}),
    fence: session.fence,
    acquisitionGeneration: session.acquisitionGeneration,
    observedAt
  }
}
