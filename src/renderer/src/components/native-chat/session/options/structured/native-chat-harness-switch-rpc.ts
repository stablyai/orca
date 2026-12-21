import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../../../shared/identifiers/non-secure-context-uuid'
import type {
  AgentSessionMutationResult,
  AgentSessionTargetSelectionResult
} from '../../../../../../../shared/agent-session/agent-session-wire'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  harnessSwitchModelLabel,
  type AgentSessionChangeSurface,
  type StructuredAgentSessionStagedTargetSelection
} from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatComposerPickedSwitch } from '../controls/native-chat-harness-switcher-options'
import type { NativeChatComposerTargetSelection } from '../../../drafts/native-chat-composer-draft-storage'

export async function setStructuredSessionStagedTarget(args: {
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null | undefined
  targetSelection: StructuredAgentSessionTargetSelection | null
}): Promise<boolean> {
  try {
    const result = await callStructuredAgentSession<
      AgentSessionMutationResult<AgentSessionTargetSelectionResult>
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
    })
    return result.ok
  } catch {
    return false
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

export type OptimisticHarnessSwitchState = {
  scopeKey: string
  fromAgent: string
  target: NativeChatComposerTargetSelection | null
  pending: boolean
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

export function sendableTargetSelection(
  picked: NativeChatComposerTargetSelection
): StructuredAgentSessionTargetSelection {
  return {
    agent: picked.agent,
    ...(picked.options ? { options: picked.options } : {}),
    ...(picked.permissionMode ? { permissionMode: picked.permissionMode } : {})
  }
}

/** The pick fields of the switch control: what the composer shows and what each send carries. */
export function harnessSwitchPickFields(args: {
  activeAgent: string
  current:
    | (NativeChatComposerTargetSelection & StructuredAgentSessionStagedTargetSelection)
    | undefined
  sendReleased: boolean
}): {
  pendingSwitch:
    | (NativeChatComposerPickedSwitch & { changedVia?: AgentSessionChangeSurface })
    | null
  targetSelection?: StructuredAgentSessionTargetSelection
  pickedTargetSelection?: StructuredAgentSessionTargetSelection
  targetModelLabel?: string
} {
  const { activeAgent, current, sendReleased } = args
  return {
    pendingSwitch: current
      ? {
          ...pickedSwitchSummary(current),
          ...(current.changedBy?.via ? { changedVia: current.changedBy.via } : {})
        }
      : null,
    ...(sendReleased
      ? { targetSelection: current ? sendableTargetSelection(current) : { agent: activeAgent } }
      : {}),
    ...(current
      ? {
          pickedTargetSelection: sendableTargetSelection(current),
          targetModelLabel:
            current.modelLabel ??
            (current.options?.model
              ? harnessSwitchModelLabel(current.agent, current.options.model)
              : undefined)
        }
      : {})
  }
}
