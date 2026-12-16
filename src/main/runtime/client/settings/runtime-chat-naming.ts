import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type {
  HostChatNaming,
  HostChatNamingUpdate
} from '../../../../shared/settings/host-chat-naming'
import { normalizeSourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { setSourceControlActionDefault } from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { replaySourceControlAiModelEdits } from '../../../../shared/source-control/ai/settings/source-control-ai-action-model-edits'
import type { SourceControlAiModelChoice } from '../../../../shared/source-control/ai/settings/source-control-ai-settings-types'

type NamingSettings = Pick<
  GlobalSettings,
  'sourceControlAi' | 'commitMessageAi' | 'antigravityChatNaming' | 'antigravityChatAuth'
>

// Generation reads the owning host's local picks. Keep other host IDs and commands private.
function localChoice(choice: SourceControlAiModelChoice) {
  return {
    selectedModelByAgent: {
      ...choice.selectedModelByAgent,
      ...choice.selectedModelByAgentByHost?.local
    },
    selectedThinkingByModel: choice.selectedThinkingByModel ?? {}
  }
}

export function projectChatNaming(settings: NamingSettings): HostChatNaming {
  const source =
    settings.sourceControlAi ??
    normalizeSourceControlAiSettings(undefined, settings.commitMessageAi)
  const choice = source.modelOverridesByOperation?.conversationName
  const { agentId, commandInputTemplate, agentArgs } = source.actions?.conversationName ?? {}
  return {
    antigravityChatNaming: settings.antigravityChatNaming === true,
    antigravityAuthMethod: settings.antigravityChatAuth?.method,
    hasCustomCommand: Boolean(source.customAgentCommand.trim()),
    sourceControlAi: {
      enabled: source.enabled,
      agentId: source.agentId,
      ...localChoice(source),
      actions: { conversationName: { agentId, commandInputTemplate, agentArgs } },
      modelOverridesByOperation: choice ? { conversationName: localChoice(choice) } : {},
      customAgentCommand: '',
      instructionsByOperation: {}
    }
  }
}

export function applyChatNaming(
  settings: NamingSettings,
  { modelEdits, ...recipe }: HostChatNamingUpdate
) {
  const source = normalizeSourceControlAiSettings(
    settings.sourceControlAi,
    settings.commitMessageAi
  )
  source.actions = setSourceControlActionDefault(source.actions, 'conversationName', recipe)
  if (modelEdits?.length) {
    const choice = replaySourceControlAiModelEdits({
      settings,
      target: { type: 'global' },
      actionId: 'conversationName',
      edits: modelEdits,
      hostKeys: []
    })
    source.modelOverridesByOperation = {
      ...source.modelOverridesByOperation,
      conversationName: choice
    }
  }
  return source
}
