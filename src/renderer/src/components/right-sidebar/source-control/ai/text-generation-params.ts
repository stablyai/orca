import {
  CUSTOM_AGENT_ID,
  getCommitMessageAgentCapability,
  isCustomAgentId
} from '#shared/source-control/ai/generation/commit-message-agent-spec'
import type { ResolvedSourceControlAiGenerationParams } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type CommitMessageGenerationAgentChoice =
  | ResolvedSourceControlAiGenerationParams['agentId']
  | ''

export function buildCommitMessageGenerationParams(args: {
  agentId: CommitMessageGenerationAgentChoice
  commandTemplate: string
  agentArgs?: string
  baseParams: ResolvedSourceControlAiGenerationParams | null
  settings: Pick<GlobalSettings, 'agentCmdOverrides'> | null | undefined
  customAgentCommand?: string
}): ResolvedSourceControlAiGenerationParams | null {
  if (!args.agentId) {
    return null
  }
  if (isCustomAgentId(args.agentId)) {
    return {
      agentId: CUSTOM_AGENT_ID,
      model: '',
      customPrompt: args.baseParams?.customPrompt,
      commandInputTemplate: args.commandTemplate,
      ...(args.agentArgs !== undefined ? { agentArgs: args.agentArgs } : {}),
      customAgentCommand: args.baseParams?.customAgentCommand ?? args.customAgentCommand ?? ''
    }
  }
  const capability = getCommitMessageAgentCapability(args.agentId)
  if (!capability) {
    return null
  }
  const sameResolvedAgent = args.baseParams?.agentId === args.agentId
  const baseModel = sameResolvedAgent ? args.baseParams?.model : undefined
  const usesOrcaDefaultModel = !baseModel || args.baseParams?.usesOrcaDefaultModel === true
  const modelId = baseModel || capability.defaultModelId
  const model = capability.models.find((candidate) => candidate.id === modelId)
  const baseThinkingLevel = sameResolvedAgent ? args.baseParams?.thinkingLevel : undefined
  const usesOrcaDefaultEffort =
    !baseThinkingLevel || args.baseParams?.usesOrcaDefaultEffort === true
  const thinkingLevel = baseThinkingLevel || model?.defaultThinkingLevel
  const agentCommandOverride = args.settings?.agentCmdOverrides?.[args.agentId]?.trim()
  const customAgentCommand = args.baseParams?.customAgentCommand ?? args.customAgentCommand
  return {
    agentId: args.agentId,
    model: modelId,
    ...(usesOrcaDefaultModel ? { usesOrcaDefaultModel: true } : {}),
    ...(thinkingLevel
      ? { thinkingLevel, ...(usesOrcaDefaultEffort ? { usesOrcaDefaultEffort: true } : {}) }
      : {}),
    commandInputTemplate: args.commandTemplate,
    ...(args.agentArgs !== undefined ? { agentArgs: args.agentArgs } : {}),
    ...(customAgentCommand ? { customAgentCommand } : {}),
    ...(agentCommandOverride ? { agentCommandOverride } : {})
  }
}
