import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  type SourceControlActionRecipe
} from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { chatAgentNamingPath } from '../../../shared/source-control/ai/generation/chat-agent-naming-path'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export function usesChatAgentForNaming(
  recipe: Pick<SourceControlActionRecipe, 'agentId' | 'agentArgs'> | undefined
): boolean {
  return !recipe?.agentId && !recipe?.agentArgs?.trim()
}

export function canChatAgentGenerateName(
  provider: string,
  settings: Pick<GlobalSettings, 'antigravityChatNaming'>
): boolean {
  if (chatAgentNamingPath(provider) === 'skipped') {
    return false
  }
  return provider !== 'antigravity' || settings.antigravityChatNaming === true
}

/** Agents that name natively pick their own model, so the setting covers only CLI naming. */
export function namesWithChatModel(
  settings: Pick<GlobalSettings, 'nativeChatNameUsesChatModel'>,
  recipe: Parameters<typeof usesChatAgentForNaming>[0],
  record: Pick<AgentSessionRecord, 'provider' | 'options'>
): boolean {
  return (
    settings.nativeChatNameUsesChatModel === true &&
    Boolean(record.options?.model) &&
    usesChatAgentForNaming(recipe) &&
    chatAgentNamingPath(record.provider) === 'cli'
  )
}

export function runsOnChatModel(
  settings: Pick<GlobalSettings, 'nativeChatNameUsesChatModel' | 'sourceControlAi'>,
  record: Pick<AgentSessionRecord, 'provider' | 'options'>
): boolean {
  return namesWithChatModel(settings, settings.sourceControlAi?.actions?.conversationName, record)
}

function hasModelChoice(settings: Pick<GlobalSettings, 'sourceControlAi'>): boolean {
  const choice = settings.sourceControlAi?.modelOverridesByOperation?.conversationName
  return Boolean(
    choice &&
    (Object.keys(choice.selectedModelByAgent ?? {}).length ||
      Object.keys(choice.selectedModelByAgentByHost ?? {}).length ||
      Object.keys(choice.selectedThinkingByModel ?? {}).length)
  )
}

export function keepsAutomaticGeneration(
  settings: Pick<
    GlobalSettings,
    'sourceControlAi' | 'antigravityChatNaming' | 'nativeChatNameUsesChatModel'
  >,
  record: Pick<AgentSessionRecord, 'provider' | 'location' | 'options'>
): boolean {
  if (
    record.location.wslDistro !== null ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID
  ) {
    return false
  }
  const recipe = settings.sourceControlAi?.actions?.conversationName
  if (usesChatAgentForNaming(recipe) && !canChatAgentGenerateName(record.provider, settings)) {
    return false
  }
  if (record.provider === 'antigravity' && settings.antigravityChatNaming === true) {
    return true
  }
  if (namesWithChatModel(settings, recipe, record)) {
    return true
  }
  return (
    hasModelChoice(settings) ||
    (!!recipe &&
      (!!recipe.agentId ||
        !!recipe.agentArgs?.trim() ||
        (recipe.commandInputTemplate !== undefined &&
          recipe.commandInputTemplate.trim() !==
            DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.conversationName)))
  )
}
