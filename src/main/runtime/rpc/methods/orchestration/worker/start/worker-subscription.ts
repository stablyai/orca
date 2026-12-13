import {
  BotAgentSetupSchema,
  validFallbacks
} from '../../../../../../../shared/bots/bot-agent-setup'
import { agentChatPermissionModes } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { chooseSubscription } from '../../../../../../providers/accounts/subscription-fallback'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { CoordinatorChatPermission } from './worker-chat-permission'
import type { WorkerStartInput } from './worker-start-input'

function refuse(message: string): never {
  throw new OrchestrationError('invalid_argument', message, { effectsApplied: false })
}

/** Resolve before creating a task or worktree, leaving placement and worker permission checks intact. */
export function chooseWorkerLaunch(
  runtime: OrcaRuntimeService,
  params: WorkerStartInput,
  permission: CoordinatorChatPermission | undefined,
  followUp: boolean
): WorkerStartInput {
  const { fallbackSetup: first, secondFallbackSetup: second, ...start } = params
  if (!first && !second) {
    return params
  }
  const primary = BotAgentSetupSchema.safeParse({
    agent: params.agent,
    launch: { model: params.model }
  })
  if (
    !first ||
    !primary.success ||
    !params.model ||
    params.terminal ||
    params.on ||
    params.retryOf ||
    params.crossStoreParent ||
    params.adoptTaskId ||
    params.botOwner ||
    followUp ||
    !validFallbacks(primary.data, first, second)
  ) {
    refuse('Fallback needs a new local worker and distinct providers with explicit models.')
  }
  for (const setup of second ? [first, second] : [first]) {
    if (
      !setup.launch?.model ||
      Object.keys(setup.launch.options ?? {}).some((key) => key !== 'effort')
    ) {
      refuse('Set a fallback model and optionally its effort.')
    }
  }
  const choice = chooseSubscription(runtime, primary.data, first, second)
  if (choice === 'primary') {
    return start
  }
  if (choice === 'defer') {
    refuse('Every approved worker subscription is spent. No worker started.')
  }
  if (
    !permission ||
    permission.mode === 'own' ||
    !agentChatPermissionModes(choice.agent)?.modes.includes(permission.mode)
  ) {
    refuse('The backup cannot inherit the coordinator permission mode.')
  }
  return {
    ...start,
    agent: choice.agent,
    model: choice.launch?.model,
    effort: choice.launch?.options?.effort
  }
}
