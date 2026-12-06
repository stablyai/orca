import { DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES } from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export function keepsAutomaticGeneration(
  settings: Pick<GlobalSettings, 'sourceControlAi' | 'antigravityChatNaming'>,
  record: AgentSessionRecord
): boolean {
  if (record.provider === 'antigravity' && settings.antigravityChatNaming === true) {
    return true
  }
  const recipe = settings.sourceControlAi?.actions?.conversationName
  return (
    !!recipe &&
    (recipe.agentId !== undefined ||
      recipe.agentArgs !== undefined ||
      (recipe.commandInputTemplate !== undefined &&
        recipe.commandInputTemplate !==
          DEFAULT_SOURCE_CONTROL_ACTION_COMMAND_TEMPLATES.conversationName))
  )
}
