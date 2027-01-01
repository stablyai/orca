import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionSteering } from '../../acp-dialects/acp-steering-dialect'
import { askAcpContextReport } from '../../turns/acp-context-report'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'
import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import { requestAcpCompaction } from '../../turns/acp-compaction-request'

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
          compactSession: (signal: AbortSignal) =>
            requestAcpCompaction({
              compactRequest,
              connection: child.connection,
              sessionId,
              initialized,
              signal
            })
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
