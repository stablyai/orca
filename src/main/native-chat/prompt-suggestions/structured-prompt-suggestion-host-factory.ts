import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { StructuredPromptSuggestionController } from './structured-prompt-suggestion-controller'
import type {
  StructuredPromptSuggestionControllerDeps,
  StructuredPromptSuggestionControllerSettings,
  StructuredSidecarPromptSuggestionsHostHook
} from './structured-prompt-suggestion-wiring'

export function createHostSidecarPromptSuggestions(
  deps: {
    sidecarPromptSuggestions?: {
      isEnabled: () => boolean
      getSettings: () => StructuredPromptSuggestionControllerSettings
      onSettingsChanged?: StructuredPromptSuggestionControllerDeps['onSettingsChanged']
      getAgentEnvResolvers?: StructuredPromptSuggestionControllerDeps['getAgentEnvResolvers']
    }
    resolveWorkspacePath: StructuredPromptSuggestionControllerDeps['resolveWorkspacePath']
    stateDirectory?: string
    logger?: StructuredAgentSessionLogger
  },
  store: { getRecord: StructuredPromptSuggestionControllerDeps['getRecord'] },
  adapter: {
    promptSuggestionInterestChanged?: StructuredPromptSuggestionControllerDeps['nativeInterest']
    predictionCapability?: StructuredPromptSuggestionControllerDeps['predictionCapability']
    generateText?: StructuredPromptSuggestionControllerDeps['generateNativeText']
  },
  getHost: () => {
    hasChildWorkOpen: (sessionId: string) => boolean
    clearPromptSuggestions: () => void
    publishPromptSuggestion: StructuredPromptSuggestionControllerDeps['publishPromptSuggestion']
  } | null
): StructuredSidecarPromptSuggestionsHostHook | undefined {
  return deps.sidecarPromptSuggestions
    ? new StructuredPromptSuggestionController({
        ...deps.sidecarPromptSuggestions,
        getRecord: (id) => store.getRecord(id),
        resolveWorkspacePath: deps.resolveWorkspacePath,
        stateDirectory: deps.stateDirectory,
        hasChildWorkOpen: (id) => getHost()?.hasChildWorkOpen(id) ?? false,
        clearPromptSuggestions: () => getHost()?.clearPromptSuggestions(),
        publishPromptSuggestion: (id, s) => getHost()?.publishPromptSuggestion(id, s),
        nativeInterest: adapter.promptSuggestionInterestChanged?.bind(adapter),
        predictionCapability: adapter.predictionCapability?.bind(adapter),
        generateNativeText: adapter.generateText
          ? (input) => adapter.generateText!(input)
          : undefined,
        logger: deps.logger
      })
    : undefined
}
