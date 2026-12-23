import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionSteering } from '../../acp-dialects/acp-steering-dialect'
import { askAcpContextReport } from '../../turns/acp-context-report'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import type { AcpCompactRequest } from '../../acp-dialects/acp-compact-request-dialect'

/** The spec's dialect, how its turns compact (a slash command, the agent's own request, or the
 *  spec's own side channel) and what follows its last prompt. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  steering: AcpSessionSteering | undefined,
  initialized: InitializeResponse,
  now: () => number
): Pick<
  AcpStructuredTurnsDeps,
  | 'dialect'
  | 'steering'
  | 'steeringUnconfirmed'
  | 'compactCommand'
  | 'compactSession'
  | 'onPromptsDone'
  | 'onQueueBoundary'
> {
  const { spec } = launch
  const compactSession = spec.compactSession
  const compactRequest = spec.compactRequest
  return {
    dialect: spec.dialect,
    steering: steering && { sessionId, protocol: steering },
    steeringUnconfirmed: spec.dialect.sessionSteering && 'probe' in spec.dialect.sessionSteering,
    compactCommand: spec.dialect.compactCommand,
    onPromptsDone: () => {
      if (child.lane) {
        askAcpContextReport(child, child.lane, now)
      }
    },
    onQueueBoundary: () => {
      if (!child.ended && child.journalClosed === null) {
        child.events?.publish({ queueOnly: true })
      }
    },
    ...(compactRequest
      ? {
          compactSession: () => requestAcpCompaction(compactRequest, child, sessionId, initialized)
        }
      : compactSession
        ? {
            compactSession: (signal: AbortSignal) =>
              compactSession({
                launch: {
                  command: launch.command,
                  prefixArgs: launch.prefixArgs,
                  ...acpProcessEnvironment(launch)
                },
                cwd: child.cwd,
                sessionId,
                signal
              })
          }
        : {})
  }
}

async function requestAcpCompaction(
  compactRequest: AcpCompactRequest,
  child: AcpStructuredChild,
  sessionId: string,
  initialized: InitializeResponse
): Promise<void> {
  const request = compactRequest.request(initialized, sessionId)
  if (!request) {
    throw new Error(compactRequest.unavailable)
  }
  const refusal = compactRequest.refusal(
    await child.connection.requestExtension(request.method, request.params, request.timeoutMs)
  )
  if (refusal !== undefined) {
    throw new Error(refusal)
  }
}
