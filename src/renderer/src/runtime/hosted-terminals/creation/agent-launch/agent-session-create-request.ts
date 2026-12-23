import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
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
import {
  matchesWebSessionIntentOwner,
  type captureRuntimeEnvironmentCall
} from '../../../web-session-tabs-sync/identity/web-runtime-session-environment'

import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError,
  unwrapRuntimeRpcResult
} from '../../../rpc/calls/runtime-rpc-result'
import {
  readCreatedAgentTerminalIdentity,
  readLegacyAgentTerminalIdentity
} from '../web-runtime-terminal-identity'
import type { CreateWebRuntimeSessionTerminalOnHostArgs } from '../terminal-create-contracts'

import type { WebSessionIntentOwner } from '../../../web-session-tabs-sync/identity/web-session-intent-owner'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { captureHandoffReveal } from './reveal-recovered-handoff'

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
  owner: WebSessionIntentOwner,
  {
    isCancelled,
    handoffReceipt,
    worktreeId
  }: Pick<
    CreateWebRuntimeSessionTerminalOnHostArgs,
    'isCancelled' | 'handoffReceipt' | 'worktreeId'
  >
) {
  const { environmentId } = owner
  const runtimeId = handoffReceipt && readRuntimeHostStatusEntry(environmentId)?.status?.runtimeId
  let dispatched: StructuredCreateCall | undefined
  const lookup = async (original: StructuredCreateCall, current: () => boolean) => {
    if (
      !current() ||
      !(await runtimeEnvironmentSupportsCapability(
        environmentId,
        AGENT_SESSION_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY
      )) ||
      !current()
    ) {
      return null
    }
    return call({ ...original, params: { ...original.params, clientOperationReplayOnly: true } })
  }
  const replay = async (failureCode?: string) => {
    const original = dispatched
    dispatched = undefined
    if (!original) {
      return null
    }
    const paired = () => matchesWebSessionIntentOwner(owner)
    const result = await lookup(original, paired).catch(() => undefined)
    if (result?.ok) {
      return result
    }
    // A connection loss can interrupt the capability probe or the lookup itself.
    const code = result?.error.code ?? failureCode
    const canRetryLookup =
      result === undefined ||
      code === 'runtime_manually_disconnected' ||
      code === 'remote_runtime_unavailable' ||
      code === 'runtime_timeout' ||
      (result && isUnconfirmedAgentCreateFailure(result.error))
    if (
      handoffReceipt &&
      runtimeId &&
      owner.pairingRevision !== undefined &&
      paired() &&
      canRetryLookup
    ) {
      // Reconnection alone must never re-send a prompt or select a terminal.
      handoffReceipt.findAfterReconnect = async (eligible) => {
        const reveal = captureHandoffReveal(owner, worktreeId)
        const current = () => {
          const host = readRuntimeHostStatusEntry(environmentId)
          return (
            paired() &&
            host?.status?.runtimeId === runtimeId &&
            host.snapshot?.transport !== 'disconnected' &&
            eligible()
          )
        }
        const answer = await lookup(original, current)
        if (!answer?.ok) {
          return false
        }
        if (!current()) {
          return 'not-revealed'
        }
        const { terminal } = readCreatedAgentTerminalIdentity(answer.result)
        return reveal(terminal, current)
      }
    }
    return null
  }
  const readIdentity = (
    method: AgentCreateCall['method'] | 'lookup',
    id: string,
    result: unknown
  ) => {
    try {
      const identity =
        method === 'session.tabs.createTerminal'
          ? readLegacyAgentTerminalIdentity(result)
          : readCreatedAgentTerminalIdentity(result)
      if (handoffReceipt) {
        handoffReceipt.createUnconfirmed = false
        handoffReceipt.launchPtyId =
          method !== 'lookup' && identity.terminal.launchHandle
            ? toRemoteRuntimePtyId(identity.terminal.launchHandle, environmentId)
            : undefined
      }
      return identity
    } catch (error) {
      if (!handoffReceipt) {
        throw error
      }
      // An accepted create with unreadable coordinates permits lookup, never another spawn.
      handoffReceipt.createUnconfirmed = true
      throw new RuntimeRpcCallError({
        id,
        ok: false,
        error: {
          code: 'invalid_runtime_response',
          message: error instanceof Error ? error.message : String(error),
          data: { createUnconfirmed: true }
        }
      })
    }
  }
  const callAgentCreate = async (request: AgentCreateCall) => {
    if (!isCancelled?.()) {
      if (request.method === 'terminal.createAgentSession') {
        dispatched = request
      }
      try {
        const response = await call(request)
        return readIdentity(request.method, response.id, unwrapRuntimeRpcResult(response))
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
        return readIdentity('lookup', recovered.id, recovered.result)
      }
    }
    throw new DOMException('Agent launch cancelled', 'AbortError')
  }
  const recoverAgentCreate = async (error: unknown) => {
    if (!handoffReceipt?.createUnconfirmed) {
      throw error
    }
    // Never let a failed lookup authorize a legacy create or erase the original uncertainty.
    const recovered = await replay(error instanceof RuntimeRpcCallError ? error.code : undefined)
    if (!recovered?.ok) {
      throw error
    }
    return readIdentity('lookup', recovered.id, recovered.result)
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
