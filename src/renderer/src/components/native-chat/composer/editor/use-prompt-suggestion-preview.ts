import { useState } from 'react'
import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import {
  type PromptSuggestionPreview,
  currentPromptSuggestionPreview,
  promptSuggestionPreviewKey
} from './native-chat-prompt-suggestion-accept'

export function usePromptSuggestionPreview(
  scope: string,
  draft: string,
  suggestion: NativeChatComposerFieldProps['promptSuggestion'],
  isComposing: () => boolean
): {
  text: string | undefined
  dismiss: () => void
  handleKey: (event: React.KeyboardEvent<HTMLElement>) => boolean
} {
  const [preview, setPreview] = useState<PromptSuggestionPreview | null>(null)
  const text = currentPromptSuggestionPreview(preview, scope, draft, suggestion)
  if (preview && !text) {
    setPreview(null)
  }
  return {
    text,
    dismiss: () => setPreview(null),
    handleKey(event) {
      if (
        !suggestion ||
        !draft ||
        !promptSuggestionPreviewKey(event.nativeEvent, !!text, isComposing)
      ) {
        return false
      }
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) {
        setPreview(text ? null : { scope, id: suggestion.id, draft })
      }
      return true
    }
  }
}
