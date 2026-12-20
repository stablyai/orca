import { resolveTerminalProfile } from '../../../../../../../shared/agent-launch/choices/terminal-profile'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { LocalWorkerStartRequest, WorkerStartInput } from './worker-start-input'

export function workerProfileInput(
  params: WorkerStartInput,
  runtime: LocalWorkerStartRequest['runtime']
): WorkerStartInput {
  const selector = params.agent
  if (!selector || !/^(codex|claude)@/.test(selector)) {
    return params
  }
  const profile = resolveTerminalProfile(
    selector,
    runtime.requireStore().getSettings().terminalProfiles
  )
  if (!profile || params.on || params.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      'Choose a saved terminal profile on this host for a fresh worker.',
      { effectsApplied: false }
    )
  }
  return {
    ...params,
    agent: profile.agent,
    profileArgs: profile.agentArgs,
    profileSelector: selector
  }
}
