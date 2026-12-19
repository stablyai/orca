import type { InitializeResponse } from '../../generated/acp-protocol.generated'
import { acpKeepsSessionAfterLoss, type AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import { askAcpContextReport } from '../../turns/acp-context-report'
import { acpNoModelSelected } from '../../turns/acp-model-command'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'

/** The spec's dialect, initialized steering facts, how its turns compact, and what follows its last prompt. */
export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  now: () => number,
  initialized: InitializeResponse
): {
  turns: Pick<
    AcpStructuredTurnsDeps,
    | 'steering'
    | 'dialect'
    | 'compactCommand'
    | 'compactSession'
    | 'onPromptsDone'
    | 'onQueueBoundary'
    | 'keepSessionAfterLoss'
    | 'modelRefusal'
  >
  liveSteering: 'inject' | undefined
} {
  const { spec } = launch
  const compactSession = spec.compactSession
  const steering = spec.dialect.sessionSteering
  const steeringSupported = steering?.supported(initialized) === true
  const promptSteering = spec.dialect.promptSteering
  const promptSteersSupported =
    spec.dialect.promptSteers === true && (promptSteering?.supported(initialized) ?? true)
  const dialect =
    spec.dialect.promptSteers && !promptSteersSupported
      ? { ...spec.dialect, promptSteers: undefined, steerReadEndsPrompt: undefined }
      : spec.dialect
  const liveSteering =
    (spec.dialect.steerCommand && child.options.hasSteerCommand) ||
    (steering?.live && steeringSupported) ||
    (promptSteering?.live && promptSteersSupported)
      ? ('inject' as const)
      : undefined
  return {
    liveSteering,
    turns: {
      steering: steeringSupported ? { sessionId, protocol: steering } : undefined,
      dialect,
      compactCommand: spec.dialect.compactCommand,
      keepSessionAfterLoss: (error) => acpKeepsSessionAfterLoss(child, error),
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
}
