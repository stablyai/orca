import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The spec's dialect and how its turns compact: a slash command, or the spec's own side channel. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  cwd: string,
  sessionId: string
): Pick<AcpStructuredTurnsDeps, 'dialect' | 'compactCommand' | 'compactSession'> {
  const { spec } = launch
  const compactSession = spec.compactSession
  return {
    dialect: spec.dialect,
    compactCommand: spec.dialect.compactCommand,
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
