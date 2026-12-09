import type { PendingDaemonSpawnOperation } from './daemon-pty-runtime-state'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

export function buildExitedBeforeSpawnReplyResult(params: {
  sessionId: string
  result: CreateOrAttachResult
  operation: PendingDaemonSpawnOperation
  knownIncarnationId: string | undefined
  onMatched: (exitCode: number, incarnationId: string | undefined) => void
}): PtySpawnResult | null {
  const { sessionId, result, operation, knownIncarnationId, onMatched } = params
  const matchingExit = (operation.exitsBySessionId.get(sessionId) ?? []).find(
    (exit) =>
      !(exit.incarnationId && operation.ignoredExitIncarnationIds.has(exit.incarnationId)) &&
      ((exit.incarnationId === undefined &&
        result.incarnationId === undefined &&
        knownIncarnationId === undefined) ||
        (exit.incarnationId !== undefined &&
          result.incarnationId !== undefined &&
          exit.incarnationId === result.incarnationId))
  )
  if (!matchingExit) {
    return null
  }
  onMatched(matchingExit.code, result.incarnationId)
  // Exit can beat control or recovery work; return its proof without republishing dead session state.
  return {
    id: sessionId,
    exitedBeforeSpawnReply: true,
    ...(matchingExit.cause ? { exitCause: matchingExit.cause } : {}),
    ...(result.incarnationId ? { incarnationId: result.incarnationId } : {}),
    ...(result.agentSessionEnsure ? { agentSessionEnsure: result.agentSessionEnsure } : {}),
    ...(!result.isNew ? { isReattach: true } : {})
  }
}
