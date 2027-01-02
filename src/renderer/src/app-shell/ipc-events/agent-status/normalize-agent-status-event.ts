import type { AgentStatusMetadata } from '@/store/slices/agent-status/contracts/agent-status-contract'
import {
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'

export function normalizeAgentStatusEvent(
  data: AgentStatusIpcPayload
): ParsedAgentStatusPayload | null {
  return normalizeAgentStatusPayload({
    state: data.state,
    workingMode: data.workingMode,
    passiveWaitReason: data.restoredUnconfirmed ? undefined : data.passiveWaitReason,
    prompt: data.prompt,
    agentType: data.agentType,
    harness: data.harness,
    model: data.model,
    modelSwitchCommand: data.modelSwitchCommand,
    toolName: data.toolName,
    toolInput: data.toolInput,
    interactivePrompt: data.interactivePrompt,
    lastAssistantMessage: data.lastAssistantMessage,
    lastAssistantMessageIsToolOutput: data.lastAssistantMessageIsToolOutput,
    interrupted: data.interrupted,
    sessionBoundary: data.sessionBoundary,
    hasEarlierTurns: data.hasEarlierTurns,
    turnCompletedAt: data.turnCompletedAt,
    attentionTurnAt: data.attentionTurnAt,
    subagents: data.subagents,
    mainAgent: data.mainAgent,
    permissionSettled: data.permissionSettled
  })
}

export function normalizeAgentStatusMetadata(
  data: AgentStatusIpcPayload,
  authorityRestartId?: string
): AgentStatusMetadata | undefined {
  if (
    !data.providerSession &&
    !data.launchToken &&
    data.launchConfig === undefined &&
    !authorityRestartId &&
    !data.paneOwner &&
    data.executionHost !== 'shared' &&
    data.orcaSessionId === undefined
  ) {
    return undefined
  }
  return {
    ...(authorityRestartId ? { authorityRestartId } : {}),
    ...(data.providerSession ? { providerSession: data.providerSession } : {}),
    ...(data.orcaSessionId !== undefined ? { orcaSessionId: data.orcaSessionId } : {}),
    ...(data.launchToken ? { launchToken: data.launchToken } : {}),
    ...(data.launchConfig !== undefined ? { launchConfig: data.launchConfig } : {}),
    ...(data.paneOwner ? { paneOwner: data.paneOwner } : {}),
    ...(data.executionHost === 'shared' ? { executionHost: 'shared' as const } : {})
  }
}
