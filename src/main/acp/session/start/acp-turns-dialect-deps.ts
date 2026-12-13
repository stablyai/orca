import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import { acpInitializedDialect } from '../../acp-dialects/acp-initialized-dialect'
import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { askAcpContextReport } from '../../turns/acp-context-report'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The dialect its build advertised at initialize, how its turns compact (a slash command, or the spec's own side channel) and
 *  what follows its last prompt. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  now: () => number,
  initialized: InitializeResponse
): Pick<
  AcpStructuredTurnsDeps,
  'dialect' | 'compactCommand' | 'compactSession' | 'onPromptsDone' | 'onQueueBoundary'
> {
  const { spec } = launch
  const compactSession = spec.compactSession
  return {
    dialect: acpInitializedDialect(spec.dialect, initialized),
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
