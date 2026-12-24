import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { acpNoModelSelected } from '../../turns/acp-model-command'
import { askAcpContextReport } from '../../turns/acp-context-report'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The spec's dialect, how its turns compact (a slash command, or the spec's own side channel) and
 *  what follows its last prompt. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  now: () => number,
  promptSteers?: boolean
): Pick<
  AcpStructuredTurnsDeps,
  | 'dialect'
  | 'compactCommand'
  | 'compactSession'
  | 'onPromptsDone'
  | 'onQueueBoundary'
  | 'modelRefusal'
> {
  const { spec } = launch
  const compactSession = spec.compactSession
  return {
    dialect: promptSteers ? { ...spec.dialect, promptSteers: true } : spec.dialect,
    compactCommand: spec.dialect.compactCommand,
    modelRefusal: (error) => acpNoModelSelected(spec.dialect, child.options, error),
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
