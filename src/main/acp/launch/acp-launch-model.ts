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
