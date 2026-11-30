import {
  getRuntimeEnvironmentRegistration,
  type RuntimeEnvironmentRegistration
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import {
  isAgentCliUpdateAgent,
  type AgentCliUpdateAgent
} from '../../../../shared/agent-launch/installation/agent-cli-update'

export type AgentCliUpdateFailureRequest = {
  hostKey: string
  agent: AgentCliUpdateAgent
  /** The opening surface's own update, so a chat retries its start once the CLI is current. */
  tryAgain: () => unknown
  registration?: RuntimeEnvironmentRegistration
}

/** Root-hosted so the dialog outlives the popover or picker whose chip opened it. */
export function openAgentCliUpdateFailure(request: AgentCliUpdateFailureRequest): void {
  useAppStore.getState().openModal('agent-cli-update-failed', {
    ...request,
    registration: request.hostKey ? getRuntimeEnvironmentRegistration(request.hostKey) : undefined
  })
}

function isTryAgain(value: unknown): value is () => unknown {
  return typeof value === 'function'
}

function isRegistration(value: unknown): value is RuntimeEnvironmentRegistration {
  return (
    typeof value === 'object' &&
    value !== null &&
    'revision' in value &&
    typeof value.revision === 'number'
  )
}

export function readAgentCliUpdateFailureRequest(
  data: Record<string, unknown>
): AgentCliUpdateFailureRequest | null {
  const { hostKey, agent, tryAgain } = data
  return typeof hostKey === 'string' &&
    typeof agent === 'string' &&
    isAgentCliUpdateAgent(agent) &&
    isTryAgain(tryAgain)
    ? {
        hostKey,
        agent,
        tryAgain,
        // Compared by identity with the host's current pairing, so only the object itself will do.
        registration: isRegistration(data.registration) ? data.registration : undefined
      }
    : null
}

export function isCurrentCliUpdateFailure(request: AgentCliUpdateFailureRequest): boolean {
  return (
    !request.hostKey ||
    (!!request.registration &&
      getRuntimeEnvironmentRegistration(request.hostKey) === request.registration &&
      !useAppStore.getState().removedRuntimeEnvironmentIds.has(request.hostKey))
  )
}
