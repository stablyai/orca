import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The spec's dialect and how its turns compact: a slash command, or the spec's own side channel. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  cwd: string,
  sessionId: string,
  child?: Pick<AcpStructuredChild, 'ended' | 'journalClosed' | 'events'>
): Pick<
  AcpStructuredTurnsDeps,
  'dialect' | 'compactCommand' | 'compactSession' | 'onQueueBoundary'
> {
  const { spec } = launch
  const compactSession = spec.compactSession
  return {
    dialect: spec.dialect,
    compactCommand: spec.dialect.compactCommand,
    ...(child
      ? {
          onQueueBoundary: () => {
            if (!child.ended && child.journalClosed === null) {
              child.events?.publish({ queueOnly: true })
            }
          }
        }
      : {}),
    ...(compactSession
      ? {
          compactSession: (signal) =>
            compactSession({
              launch: {
                command: launch.command,
                prefixArgs: launch.prefixArgs,
                ...acpProcessEnvironment(launch)
              },
              cwd,
              sessionId,
              signal
            })
        }
      : {})
  }
}
