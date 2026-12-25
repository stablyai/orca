import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { SourceControlActionRecipe } from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import { hasConfiguredChatNaming } from '../../../shared/source-control/ai/generation/conversation-name-generation'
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

export function keepsAutomaticGeneration(
  settings: Pick<
    GlobalSettings,
    'sourceControlAi' | 'antigravityChatNaming' | 'nativeChatAutoNameWithAgent'
  >,
  record: Pick<AgentSessionRecord, 'provider' | 'location'>,
  allowAgentOptIn = true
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
    (allowAgentOptIn && settings.nativeChatAutoNameWithAgent === true) ||
    hasConfiguredChatNaming(settings.sourceControlAi)
  )
}
