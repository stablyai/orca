import type { RuntimeTerminalAgentStatus } from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  runtimeNoteSendFailure,
  type RuntimeNoteSendFailure
} from './active-agent-note-send-diagnostics'

export const ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS = 15000

type TerminalAgentSendReadinessResult =
  | { status: 'sendable' }
  | { status: 'no-agent' }
  | { status: 'permission'; code: 'agent-permission' }
  | { status: 'host-update-required'; code: 'host-guarded-send-missing' }
  | RuntimeNoteSendFailure

export async function getTerminalAgentSendReadiness(
  runtimeTarget: RuntimeClientTarget,
  terminalHandle: string
): Promise<TerminalAgentSendReadinessResult> {
  try {
    const { agentStatus } = await callRuntimeRpc<{ agentStatus: RuntimeTerminalAgentStatus }>(
      runtimeTarget,
      'terminal.agentStatus',
      { terminal: terminalHandle },
      { timeoutMs: ACTIVE_AGENT_SEND_RPC_TIMEOUT_MS }
    )
    if (!agentStatus.isRunningAgent) {
      return { status: 'no-agent' }
    }
    if (agentStatus.status === 'permission') {
      return { status: 'permission', code: 'agent-permission' }
    }
    return { status: 'sendable' }
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
      return { status: 'host-update-required', code: 'host-guarded-send-missing' }
    }
    return runtimeNoteSendFailure(error)
  }
}
