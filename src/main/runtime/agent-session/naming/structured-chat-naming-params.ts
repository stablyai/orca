import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  getCommitMessageModel,
  isCustomAgentId
} from '../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../shared/source-control/ai/generation/commit-message-host-key'
import {
  normalizeSourceControlActionRecipe,
  type SourceControlActionRecipe
} from '../../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { SourceControlAiSettings } from '../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  namesWithChatModel,
  usesChatAgentForNaming
} from '../../../native-chat/conversation-naming/structured-chat-automatic-generation'
import type { resolveCommitMessageSettings } from '../../../text-generation/commit-message-text-generation'

type ResolveParams = typeof resolveCommitMessageSettings
type NamingSettings = Parameters<ResolveParams>[0] &
  Pick<GlobalSettings, 'nativeChatNameUsesChatModel'>

/** The agent and model that name this chat, on the chat's own model when that is turned on. */
export function resolveChatNamingParams(input: {
  settings: NamingSettings
  source: SourceControlAiSettings
  recipe: SourceControlActionRecipe
  record: Pick<AgentSessionRecord, 'provider' | 'options'>
  resolve: ResolveParams
}): ReturnType<ResolveParams> {
  const { settings, source, recipe, record } = input
  const resolve = (sourceControlAi: NamingSettings['sourceControlAi']) =>
    input.resolve(
      { ...settings, sourceControlAi },
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      'conversationName',
      null
    )
  if (!usesChatAgentForNaming(recipe)) {
    return resolve(settings.sourceControlAi)
  }
  const chatAgentSource: SourceControlAiSettings = {
    ...source,
    actions: {
      ...source.actions,
      conversationName: normalizeSourceControlActionRecipe({ ...recipe, agentId: record.provider })
    }
  }
  const model = record.options?.model
  if (model && namesWithChatModel(settings, recipe, record.provider)) {
    const choice = source.modelOverridesByOperation?.conversationName
    const byHost = choice?.selectedModelByAgentByHost
    const onChatModel = resolve({
      ...chatAgentSource,
      modelOverridesByOperation: {
        ...source.modelOverridesByOperation,
        conversationName: {
          ...choice,
          selectedModelByAgentByHost: {
            ...byHost,
            [LOCAL_COMMIT_MESSAGE_HOST_KEY]: {
              ...byHost?.[LOCAL_COMMIT_MESSAGE_HOST_KEY],
              [record.provider]: model
            }
          }
        }
      }
    })
    const agentId = onChatModel.ok ? onChatModel.params.agentId : null
    if (onChatModel.ok && agentId && !isCustomAgentId(agentId) && agentId === record.provider) {
      if (onChatModel.params.model === model) {
        return onChatModel
      }
      // The chat already runs this id on the same CLI, so an unlisted one (`opus[1m]`) is still safe to send.
      const unlisted = getCommitMessageModel(agentId, model)
      if (unlisted) {
        const { usesOrcaDefaultModel: _default, ...params } = onChatModel.params
        return {
          ok: true,
          params: { ...params, model, thinkingLevel: unlisted.defaultThinkingLevel }
        }
      }
    }
  }
  return resolve(chatAgentSource)
}
