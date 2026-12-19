import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import {
  DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES,
  type SourceControlActionRecipe
} from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

// These save every CLI run, so a naming run would sit in the user's own history.
const CHAT_AGENT_NAMING_HISTORY_PROVIDERS: ReadonlySet<string> = new Set([
  'copilot',
  'kimi',
  'cursor',
  'hermes',
  'kiro',
  'goose',
  'aug',
  'kilo',
  'mimo-code',
  'gemini',
  'droid',
  'qwen-code',
  'cline',
  'devin',
  'codebuddy',
  'dsh',
  'qoder-cn',
  // An Ouro agent is live: a naming prompt would be a real turn of its conversation.
  'ouro'
])

export function usesChatAgentForNaming(
  recipe: Pick<SourceControlActionRecipe, 'agentId' | 'agentArgs'> | undefined
): boolean {
  return !recipe?.agentId && !recipe?.agentArgs?.trim()
}

export function canChatAgentGenerateName(
  provider: string,
  settings: Pick<GlobalSettings, 'antigravityChatNaming'>
): boolean {
  if (CHAT_AGENT_NAMING_HISTORY_PROVIDERS.has(provider)) {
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

export function keepsAutomaticGeneration(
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
