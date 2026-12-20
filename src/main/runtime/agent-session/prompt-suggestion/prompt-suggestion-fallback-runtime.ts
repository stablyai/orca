import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { resolveGenerationTarget } from '../../../agent-hooks/first-work/first-work-generation-target'
import type { CommitMessageAgentEnvironmentResolvers } from '../../../text-generation/execution/commit-message-agent-environment'
import { generatePromptSuggestion } from '../../../text-generation/requests/prompt-suggestion-generation-request'
import {
  createPromptSuggestionFallbackController,
  type PromptSuggestionFallbackDeps
} from './prompt-suggestion-fallback-controller'

export { createPromptSuggestionFallbackController, type PromptSuggestionFallbackDeps }

export function createStructuredPromptSuggestionFallback(
  getStore: () => {
    getSettings: PromptSuggestionFallbackDeps['getSettings']
    onSettingsChanged?: (
      listener: (updates: ReturnType<PromptSuggestionFallbackDeps['getSettings']>) => void
    ) => unknown
  },
  runtime: {
    resolveWorkspace: PromptSuggestionFallbackDeps['resolveWorkspace']
    getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
    isBotHome?: (workspaceId: string) => boolean
  },
  logger: StructuredAgentSessionLogger
) {
  const controller = createPromptSuggestionFallbackController({
    getSettings: () => getStore().getSettings(),
    getRecord: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.getRecord(sessionId) ?? undefined,
    isBotHome: runtime.isBotHome,
    isWanted: (sessionId) =>
      getStructuredAgentSessionHost()?.promptSuggestions.isWanted(sessionId) ?? false,
    publish: (sessionId, suggestion) =>
      getStructuredAgentSessionHost()?.promptSuggestions.publish(sessionId, suggestion),
    resolveWorkspace: runtime.resolveWorkspace,
    resolveTarget: (workspace, agentId) =>
      resolveGenerationTarget(workspace, agentId, {
        getAgentEnvResolvers: runtime.getAgentEnvResolvers,
        getGenerationRuntime: () => ({ kind: 'host' })
      }),
    generateWithAdapter: async (input) => {
      const generateText = getStructuredAgentSessionHost()?.deps.adapter.generateText
      return generateText ? generateText(input) : null
    },
    generateWithTextAgent: async (input) => {
      const result = await generatePromptSuggestion(input)
      if (result.success) {
        return { suggestion: result.suggestion }
      }
      if (!result.canceled) {
        logger.warn('Prompt suggestion generation failed', {
          scope: 'prompt-suggestion',
          error: result.error
        })
      }
      return { suggestion: null, canceled: result.canceled }
    },
    onWarn: (message, context) => logger.warn(message, { scope: 'prompt-suggestion', ...context })
  })
  getStore().onSettingsChanged?.((updates) => {
    if (
      'nativeChatPromptSuggestions' in updates ||
      'nativeChatPromptSuggestionsFallback' in updates
    ) {
      controller.settingsChanged()
    }
  })
  return controller
}
