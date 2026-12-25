import type { CommitMessageAiSettings } from '../../../../../shared/source-control/ai/generation/commit-message-ai-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  findSavedModel,
  savedThinkingLevel
} from '../../../../../shared/source-control/ai/settings/source-control-ai-model-selection'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  getCommitMessageAgentCapability,
  isCustomAgentId,
  type CommitMessageAgentCapability,
  type CommitMessageAgentChoice,
  type CommitMessageModelCapability
} from '../../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'

export const EMPTY_COMMIT_MESSAGE_AI_SETTINGS: CommitMessageAiSettings = {
  enabled: false,
  agentId: null,
  selectedModelByAgent: {},
  selectedThinkingByModel: {},
  customPrompt: '',
  customAgentCommand: ''
}

export function readCommitMessageAiSettings(settings: GlobalSettings): CommitMessageAiSettings {
  return settings.commitMessageAi ?? EMPTY_COMMIT_MESSAGE_AI_SETTINGS
}

export function commitMessageAgentLabel(
  agentId: TuiAgent,
  capability: CommitMessageAgentCapability
): string {
  return getAgentCatalog().find((a) => a.id === agentId)?.label ?? capability.label
}

export function resolveCommitMessageSelectedModel(
  config: CommitMessageAiSettings,
  capability: CommitMessageAgentCapability
): CommitMessageModelCapability {
  const persisted = config.selectedModelByAgent[capability.id]
  if (persisted) {
    const found = findSavedModel(capability.models, capability.id, persisted)
    if (found) {
      return found
    }
  }
  return capability.models.find((m) => m.id === capability.defaultModelId) ?? capability.models[0]
}

export function resolveCommitMessageSelectedThinking(
  config: CommitMessageAiSettings,
  capability: CommitMessageAgentCapability,
  model: CommitMessageModelCapability
): string | undefined {
  if (!model.thinkingLevels) {
    return undefined
  }
  const persisted = savedThinkingLevel(
    config.selectedThinkingByModel,
    capability.models,
    capability.id,
    model.id
  )
  if (persisted && model.thinkingLevels.some((l) => l.id === persisted)) {
    return persisted
  }
  return model.defaultThinkingLevel
}

export function seedCommitMessageAiEnablePatch(
  config: CommitMessageAiSettings,
  seedAgentId: CommitMessageAgentChoice
): Partial<CommitMessageAiSettings> {
  const seedCapability = isCustomAgentId(seedAgentId)
    ? undefined
    : getCommitMessageAgentCapability(seedAgentId)
  const seedModel = seedCapability
    ? resolveCommitMessageSelectedModel(config, seedCapability)
    : null
  const seedThinking =
    seedCapability && seedModel
      ? resolveCommitMessageSelectedThinking(config, seedCapability, seedModel)
      : undefined
  const nextSelectedModelByAgent = { ...config.selectedModelByAgent }
  if (seedCapability && !nextSelectedModelByAgent[seedCapability.id]) {
    nextSelectedModelByAgent[seedCapability.id] = seedCapability.defaultModelId
  }
  const nextSelectedThinkingByModel = { ...config.selectedThinkingByModel }
  if (seedModel && seedThinking && !nextSelectedThinkingByModel[seedModel.id]) {
    nextSelectedThinkingByModel[seedModel.id] = seedThinking
  }
  return {
    enabled: true,
    agentId: seedAgentId,
    selectedModelByAgent: nextSelectedModelByAgent,
    selectedThinkingByModel: nextSelectedThinkingByModel
  }
}
