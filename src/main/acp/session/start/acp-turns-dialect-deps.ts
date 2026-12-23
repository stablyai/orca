import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionSteering } from '../../acp-dialects/acp-steering-dialect'
import { askAcpContextReport } from '../../turns/acp-context-report'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The spec's dialect, how its turns compact (a slash command, or the spec's own side channel) and
 *  what follows its last prompt. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  steering: AcpSessionSteering | undefined,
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
  | 'hasPendingRequests'
  | 'bindPendingRequestsSettled'
> {
  const { spec } = launch
  const compactSession = spec.compactSession
  let pendingWake: ReturnType<typeof setImmediate> | null = null
  const clearPendingWake = (): void => {
    if (pendingWake !== null) {
      clearImmediate(pendingWake)
      pendingWake = null
    }
  }
  return {
    dialect: spec.dialect,
    steering: steering && { sessionId, protocol: steering },
    steeringUnconfirmed: spec.dialect.sessionSteering && 'probe' in spec.dialect.sessionSteering,
    compactCommand: spec.dialect.compactCommand,
    hasPendingRequests: () => child.prompts.hasPendingRequests,
    bindPendingRequestsSettled: (listener) => {
      clearPendingWake()
      if (!listener) {
        child.prompts.setOnSettled(null)
        return
      }
      child.prompts.setOnSettled(() => {
        if (pendingWake !== null) {
          return
        }
        // Let the JSON-RPC permission/question reply flush onto the peer transport before retrying steers.
        pendingWake = setImmediate(() => {
          pendingWake = null
          if (!child.ended && !child.prompts.hasPendingRequests) {
            listener()
          }
        })
      })
    },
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
    ...(compactSession
      ? {
          compactSession: (signal) =>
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
