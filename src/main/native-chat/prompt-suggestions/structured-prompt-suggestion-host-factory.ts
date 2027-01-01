import type { ChosenSessionAccounts } from '../agent-session-wire/acquisition/structured-agent-session-chosen-account'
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
    chosenAccounts?: Pick<ChosenSessionAccounts, 'hasAnyChoice'>
    stateDirectory?: string
    logger?: StructuredAgentSessionLogger
  },
  store: { getRecord: StructuredPromptSuggestionControllerDeps['getRecord'] },
  adapter: { generateText?: StructuredPromptSuggestionControllerDeps['generateNativeText'] },
  getHost: () => {
    hasChildWorkOpen: (sessionId: string) => boolean
    publishPromptSuggestion: StructuredPromptSuggestionControllerDeps['publishPromptSuggestion']
  } | null
): StructuredSidecarPromptSuggestionsHostHook | undefined {
  return deps.sidecarPromptSuggestions
    ? new StructuredPromptSuggestionController({
        ...deps.sidecarPromptSuggestions,
        getRecord: (id) => store.getRecord(id),
        hasOwnAccount: (record) => deps.chosenAccounts?.hasAnyChoice(record) ?? false,
        resolveWorkspacePath: deps.resolveWorkspacePath,
        stateDirectory: deps.stateDirectory,
        hasChildWorkOpen: (id) => getHost()?.hasChildWorkOpen(id) ?? false,
        publishPromptSuggestion: (id, s) => getHost()?.publishPromptSuggestion(id, s),
        generateNativeText: adapter.generateText
          ? (input) => adapter.generateText!(input)
          : undefined,
        logger: deps.logger
      })
    : undefined
}
