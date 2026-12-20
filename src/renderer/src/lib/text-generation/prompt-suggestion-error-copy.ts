import { translate } from '@/i18n/i18n'

type CopyValues = Record<string, string | number>

export const PROMPT_SUGGESTION_ERROR_COPY = {
  commandTemplateEmptyPromptSuggestion: (values: CopyValues) =>
    translate(
      'sourceControl.textGeneration.errors.commandTemplateEmptyPromptSuggestion',
      'Command template is empty for prompt suggestions.',
      values
    ),
  promptSuggestionAgentUnsupported: (values: CopyValues) =>
    translate(
      'sourceControl.textGeneration.errors.promptSuggestionAgentUnsupported',
      'Choose a supported agent for prompt suggestions in Settings -> Chat -> Suggested prompts. Supported agents: {{agents}}, or Custom command.',
      values
    ),
  agentCannotGeneratePromptSuggestion: (values: CopyValues) =>
    translate(
      'sourceControl.textGeneration.errors.agentCannotGeneratePromptSuggestion',
      'Agent "{{agent}}" does not support prompt suggestions. Supported agents: {{agents}}, or Custom command.',
      values
    )
}
