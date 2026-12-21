import { AGENT_LAUNCH_CHOICES_CAPABILITY } from '../../../../../../shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  AGENT_SESSION_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY,
  AGENT_SESSION_TRUST_WORKTREE_RUNTIME_CAPABILITY,
  AGENT_SESSION_CREATE_OPTIONS_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  isUnconfirmedAgentCreateFailure,
  type AgentLaunchPreferences,
  type AgentPromptDelivery,
  type RuntimeCreateAgentSessionRequest
} from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { SessionOptionValue } from '../../../../../../shared/native-chat/input/native-chat-session-options'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  runtimeEnvironmentSupportsCapability,
  runtimeEnvironmentSupportsCapabilities
} from '../../../rpc/compatibility/runtime-capability-proof'
import { toRuntimeWorktreeSelector } from '../../../rpc/targets/runtime-worktree-selector'
import type { captureRuntimeEnvironmentCall } from '../../../web-session-tabs-sync/identity/web-runtime-session-environment'

import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../../rpc/calls/runtime-rpc-result'
import { readCreatedAgentTerminalIdentity } from '../web-runtime-terminal-identity'
import type { CreateWebRuntimeSessionTerminalOnHostArgs } from '../terminal-create-contracts'

type StructuredCreateCall = {
  method: 'terminal.createAgentSession'
  params: RuntimeCreateAgentSessionRequest
  timeoutMs: number
}

type AgentCreateCall =
  | StructuredCreateCall
  | { method: 'session.tabs.createTerminal'; params: object; timeoutMs: number }

export function guardAgentCreate(
  call: ReturnType<typeof captureRuntimeEnvironmentCall>,
  environmentId: string,
  {
    isCancelled,
    handoffReceipt
  }: Pick<CreateWebRuntimeSessionTerminalOnHostArgs, 'isCancelled' | 'handoffReceipt'>
) {
  let dispatched: StructuredCreateCall | undefined
  const replay = async () => {
    const original = dispatched
    if (
      !original ||
      !(await runtimeEnvironmentSupportsCapability(
        environmentId,
        AGENT_SESSION_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
      ))
    ) {
      return null
    }
    return call({ ...original, params: { ...original.params, clientOperationReplayOnly: true } })
  }
  const callAgentCreate = async (request: AgentCreateCall) => {
    if (!isCancelled?.()) {
      if (request.method === 'terminal.createAgentSession') {
        dispatched = request
      }
      try {
        const response = await call(request)
        if (handoffReceipt) {
          handoffReceipt.createUnconfirmed =
            !response.ok &&
            isUnconfirmedAgentCreateFailure(response.error, handoffReceipt.createUnconfirmed)
        }
        return response
      } catch (error) {
        // A pre-dispatch stop cannot resolve a previous attempt whose reply was lost.
        if (
          handoffReceipt &&
          !(error instanceof RuntimeConnectionChangedBeforeSendError) &&
          !(error instanceof Error && error.name === 'AbortError')
        ) {
          handoffReceipt.createUnconfirmed =
            !(error instanceof RuntimeRpcCallError) ||
            isUnconfirmedAgentCreateFailure(error.response.error, handoffReceipt.createUnconfirmed)
        }
        throw error
      }
    }
    if (
      request.method === 'terminal.createAgentSession' &&
      request.params.clientOperationId === dispatched?.params.clientOperationId
    ) {
      const recovered = await replay()
      if (recovered?.ok) {
        return recovered
      }
    }
    throw new DOMException('Agent launch cancelled', 'AbortError')
  }
  const recoverAgentCreate = async (error: RuntimeRpcCallError) => {
    if (!handoffReceipt?.createUnconfirmed) {
      throw error
    }
    // Never let a failed lookup authorize a legacy create or erase the original uncertainty.
    const recovered = await replay().catch(() => null)
    if (!recovered?.ok) {
      throw error
    }
    const identity = readCreatedAgentTerminalIdentity(recovered.result)
    handoffReceipt.createUnconfirmed = false
    return identity
  }
  return { callAgentCreate, recoverAgentCreate }
}

export async function agentSessionCreateCapabilities(environmentId: string) {
  const [complete, choices] = await runtimeEnvironmentSupportsCapabilities(environmentId, [
    AGENT_SESSION_CREATE_OPTIONS_RUNTIME_CAPABILITY,
    AGENT_LAUNCH_CHOICES_CAPABILITY
  ])
  return { complete, capable: complete || choices }
}

export function agentSessionCreateRequest(args: {
  worktreeId: string
  agent: TuiAgent
  agentArgs?: string | null
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  extraAgentArgs?: string
  prompt?: string
  promptDelivery?: AgentPromptDelivery
  launchPreferences?: AgentLaunchPreferences
}) {
  return {
    worktree: toRuntimeWorktreeSelector(args.worktreeId),
    agent: args.agent,
    ...(args.agentArgs !== undefined ? { agentArgs: args.agentArgs } : {}),
    ...(args.sessionOptions !== undefined
      ? {
          sessionOptions: Object.fromEntries(
            Object.entries(args.sessionOptions).map(([key, value]) => [key, String(value)])
          )
        }
      : {}),
    ...(args.extraAgentArgs !== undefined ? { extraAgentArgs: args.extraAgentArgs } : {}),
    ...(args.prompt ? { prompt: args.prompt } : {}),
    ...(args.promptDelivery ? { promptDelivery: args.promptDelivery } : {}),
    ...(args.launchPreferences ? { launchPreferences: args.launchPreferences } : {}),
    presentation: 'background' as const
  }
}

/** Negotiate once per launch so retries retain the same request after an upgrade. */
export function createAgentSessionTrustWorktreeOptions(trustWorktreeId: string | undefined) {
  let negotiated: Promise<{ trustWorktreeId?: string }> | undefined
  return (environmentId: string) => {
    negotiated ??= (async () => {
      if (!trustWorktreeId) {
        return {}
      }
      const supported = await runtimeEnvironmentSupportsCapability(
        environmentId,
        AGENT_SESSION_TRUST_WORKTREE_RUNTIME_CAPABILITY
      )
      return supported ? { trustWorktreeId } : {}
    })().catch((error: unknown) => {
      negotiated = undefined
      throw error
    })
    return negotiated
  }
}
