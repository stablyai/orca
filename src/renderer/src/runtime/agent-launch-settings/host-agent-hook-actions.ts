import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookConsentDecision } from '../../../../shared/agent-hook-listener/configuration/agent-hook-consent'

export type HostHooksTarget = { environmentId: string; pairingRevision: number }

// A hook install can load a login shell's PATH and probe the CLI on the host first.
export const HOST_HOOKS_DECIDE_TIMEOUT_MS = 180_000

export function callHostHooks<T>(
  host: HostHooksTarget,
  method: string,
  params?: unknown,
  timeoutMs = 15_000
): Promise<T> {
  return callRuntimeRpc<T>(
    { kind: 'environment', environmentId: host.environmentId },
    method,
    params,
    { timeoutMs, expectedEnvironmentPairingRevision: host.pairingRevision }
  )
}

export function decideHostAgentHooks(
  host: HostHooksTarget,
  agent: AgentHookTarget,
  decision: AgentHookConsentDecision,
  undoInstallId?: string
): Promise<{ statuses: AgentHookInstallStatus[] }> {
  return callHostHooks(
    host,
    'agentHooks.decide',
    { agent, decision, ...(undoInstallId !== undefined ? { undoInstallId } : {}) },
    HOST_HOOKS_DECIDE_TIMEOUT_MS
  )
}
