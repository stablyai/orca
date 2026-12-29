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

function hasModelChoice(settings: Pick<GlobalSettings, 'sourceControlAi'>): boolean {
  const choice = settings.sourceControlAi?.modelOverridesByOperation?.conversationName
  return Boolean(
    choice &&
    (Object.keys(choice.selectedModelByAgent ?? {}).length ||
      Object.keys(choice.selectedModelByAgentByHost ?? {}).length ||
      Object.keys(choice.selectedThinkingByModel ?? {}).length)
  )
}

export function canGenerateChatName(
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'antigravityChatNaming'>,
  record: Pick<AgentSessionRecord, 'provider' | 'location'>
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
  return true
}

// A provider title can win the initial race and still be refined after later turns.
export function keepsAutomaticGeneration(
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'antigravityChatNaming'>,
  record: Pick<AgentSessionRecord, 'provider' | 'location'>
): boolean {
  if (!canGenerateChatName(settings, record)) {
    return false
  }
  const recipe = settings.sourceControlAi?.actions?.conversationName
  if (record.provider === 'antigravity' && settings.antigravityChatNaming === true) {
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
