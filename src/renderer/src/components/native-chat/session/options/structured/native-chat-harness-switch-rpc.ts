import {
  agentSessionRefusalFailure,
  agentSessionThrownFailure,
  type AgentSessionWriteFailure
} from '#shared/agent-session/failures/agent-session-write-failure'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  harnessSwitchModelLabel,
  type StructuredAgentSessionStagedTargetSelection
} from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatComposerPickedSwitch } from '../controls/native-chat-harness-switcher-options'
import type { NativeChatComposerTargetSelection } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'

export async function setStructuredSessionStagedTarget(args: {
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null | undefined
  targetSelection: StructuredAgentSessionTargetSelection | null
}): Promise<AgentSessionWriteFailure | null> {
  try {
    // A saved pick's permission mode is any text; the host refuses one it does not know.
    const result = await callStructuredAgentSession<
      RpcResultByMethod['agentSession.setTargetSelection']
    >(args.target, 'agentSession.setTargetSelection', {
      envelope: {
        sessionId: args.sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(createBrowserUuid),
        expectedRuntimeFence: args.fence ?? null,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method: 'agentSession.setTargetSelection',
          sessionId: args.sessionId,
          fields: { targetSelection: args.targetSelection }
        })
      },
      targetSelection: args.targetSelection
    } satisfies RpcSendParamsExcept<'agentSession.setTargetSelection', 'targetSelection'>)
    return result.ok ? null : agentSessionRefusalFailure(result.refusal)
  } catch (error) {
    return agentSessionThrownFailure(
      error,
      error instanceof RuntimeRpcCallError ? error.code : undefined
    )
  }
}

export function pickedSwitchSummary(
  picked: NativeChatComposerTargetSelection
): NativeChatComposerPickedSwitch {
  const { model, effort, fastMode, serviceTier } = picked.options ?? {}
  return {
    agent: picked.agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(fastMode ? { fastMode } : {}),
    ...(serviceTier ? { serviceTier } : {})
  }
}

export function pickedSwitchModelLabel(
  picked: NativeChatComposerTargetSelection
): string | undefined {
  return (
    picked.modelLabel ??
    (picked.options?.model
      ? harnessSwitchModelLabel(picked.agent, picked.options.model)
      : undefined)
  )
}

export type OptimisticHarnessSwitchState = {
  scopeKey: string
  hostId: string
  fromAgent: string
  target: NativeChatComposerTargetSelection | null
  pending: boolean
  clearingPick?: {
    previous?: NativeChatComposerTargetSelection
    fence?: number | null
    result: Promise<AgentSessionWriteFailure | null>
  }
  settledHostBaseline?: StructuredAgentSessionTargetSelection | null
}

export function resolveHarnessSwitchCurrent(args: {
  activeAgent: string
  picked: NativeChatComposerTargetSelection | undefined
  activeOptimistic: OptimisticHarnessSwitchState | null
  stagedTargetSelection: StructuredAgentSessionStagedTargetSelection | null | undefined
  stagedTargetSupported: boolean
}): (NativeChatComposerTargetSelection & StructuredAgentSessionStagedTargetSelection) | undefined {
  const { activeAgent, picked, activeOptimistic, stagedTargetSelection, stagedTargetSupported } =
    args
  if (activeOptimistic) {
    return activeOptimistic.target ?? undefined
  }
  const localCurrent =
    picked && picked.agent !== activeAgent && picked.pickedFromAgent === activeAgent
      ? picked
      : undefined
  const hostStaged =
    stagedTargetSupported && stagedTargetSelection && stagedTargetSelection.agent !== activeAgent
      ? stagedTargetSelection
      : undefined
  if (hostStaged) {
    // The host's label names what it staged; a matching local pick's label fills in for older hosts.
    const modelLabel =
      hostStaged.modelLabel ??
      (localCurrent?.agent === hostStaged.agent &&
      localCurrent.options?.model === hostStaged.options?.model
        ? localCurrent.modelLabel
        : undefined)
    return { ...hostStaged, ...(modelLabel ? { modelLabel } : {}), pickedFromAgent: activeAgent }
  }
  return stagedTargetSupported && stagedTargetSelection !== undefined ? undefined : localCurrent
}

/** The host's kept pick, else the running agent: a pick still being saved, or never saved, is left out. */
export function confirmedHarnessSwitchAgent(
  state: Parameters<typeof resolveHarnessSwitchCurrent>[0]
): string {
  const { activeAgent, activeOptimistic } = state
  const confirmed = resolveHarnessSwitchCurrent({
    ...state,
    picked: undefined,
    activeOptimistic: activeOptimistic?.pending ? null : activeOptimistic
  })
  return confirmed?.agent ?? activeAgent
}

export function sendableTargetSelection(
  picked: NativeChatComposerTargetSelection
): StructuredAgentSessionTargetSelection {
  return {
    agent: picked.agent,
    ...(picked.options ? { options: picked.options } : {}),
    ...(picked.permissionMode ? { permissionMode: picked.permissionMode } : {})
  }
}
