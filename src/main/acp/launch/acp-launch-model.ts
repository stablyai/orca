import type { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpLaunchSpec } from './acp-launch-contract'

/**
 * The chat's saved model for the launch line. A new chat always carries it when the spec supports
 * it; a reopened chat only opts in, because a load restores the conversation's own model.
 */
export function acpLaunchModel(
  spec: Pick<AcpLaunchSpec, 'launchesWithModel' | 'launchesWithModelOnResume'>,
  resumed: boolean,
  savedModel: string | undefined
): string | undefined {
  return spec.launchesWithModel && (!resumed || spec.launchesWithModelOnResume)
    ? savedModel
    : undefined
}

/** Whether a session the launch line started on `launchModel` may adopt it as already applied. */
export function acpAdoptsLaunchModel(
  spec: Pick<AcpLaunchSpec, 'launchesWithModelOnResume'>,
  started: 'new' | 'load' | 'resume'
): boolean {
  return started === 'new' || spec.launchesWithModelOnResume === true
}

/** The model to adopt as already applied when the session reports it running: the saved value
 *  itself, or the listed key that names a saved display name (older qoder-cn chats). An absent
 *  result leaves the chat's own model write to apply the saved pick. */
export function acpRunningLaunchModel(
  spec: Pick<AcpLaunchSpec, 'dialect'>,
  options: Pick<AcpStructuredOptions, 'read' | 'runningModelId'>,
  model: string
): string | undefined {
  if (options.runningModelId(model) !== undefined) {
    return model
  }
  const key = spec.dialect.listedSelection?.({ model }, options.read().models)?.model
  return key !== undefined && options.runningModelId(key) !== undefined ? key : undefined
}
