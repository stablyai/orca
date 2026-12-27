import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

const STEP_REFUSAL_PREFIX = 'Refusing to launch Step Code:'
const STEP_REFUSAL_RECOVERY =
  'Check the Step Code command and installation in Settings → Agents, then try again.'

/** Typed pre-provider refusal: it carries no launch prompt, environment, or secret data. */
export class StepLaunchRefusalError extends OrchestrationError {
  constructor(reason: string) {
    const sentence = reason.trim().replace(/[.!?]+$/, '')
    super('agent_unconfigured', `${STEP_REFUSAL_PREFIX} ${sentence}. ${STEP_REFUSAL_RECOVERY}`)
    this.name = 'StepLaunchRefusalError'
  }
}

export function refuseStepLaunch(reason: string): never {
  throw new StepLaunchRefusalError(reason)
}
