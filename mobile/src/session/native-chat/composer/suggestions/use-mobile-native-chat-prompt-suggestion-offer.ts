import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { createPromptDismissalStore } from '../../../../../../src/shared/native-chat/input/prompt-dismissal-store'

/** The agent's suggested next prompt, as a composer may offer it. */
export type MobileNativeChatPromptSuggestion = {
  /** The conversation it belongs to; a dismissal holds for this conversation and suggestion only. */
  scope: string
  /** Tells two turns' suggestions apart, so a later one with the same text still shows. */
  id: string
  text: string
  /** Rechecked on tap: a press can land before the render that would have withdrawn it. */
  isCurrent: () => boolean
}

// Only a conversation's latest suggestion can show, so the one dismissed id per conversation suffices.
const dismissals = createPromptDismissalStore<string>()

/**
 * What the composer offers, and a tap that only fills the draft. A tap acts on the suggestion it
 * pressed, and is refused when the draft, the route's focus or the suggestion changed since.
 */
export function useMobileNativeChatPromptSuggestionOffer(args: {
  suggestion: MobileNativeChatPromptSuggestion | null
  /** The composer is empty and idle: nothing typed, sending, attached, dictated or open over it. */
  offerable: boolean
  getComposerEditGeneration: () => number
  getSendCompletionGeneration: () => number
  fill: (text: string) => void
}): {
  offered: MobileNativeChatPromptSuggestion | null
  accept: (pressed: MobileNativeChatPromptSuggestion | null) => void
  dismiss: (pressed: MobileNativeChatPromptSuggestion | null) => void
} {
  const { suggestion, offerable } = args
  const dismissed = useSyncExternalStore(dismissals.subscribe, () =>
    suggestion ? dismissals.read(suggestion.scope) : undefined
  )
  const offered =
    offerable && suggestion && suggestion.text.trim() !== '' && dismissed !== suggestion.id
      ? suggestion
      : null
  const drawnRef = useRef<{
    suggestion: MobileNativeChatPromptSuggestion
    edit: number
    focus: number
  } | null>(null)
  const latestRef = useRef(args)
  useLayoutEffect(() => {
    latestRef.current = args
    drawnRef.current = offered
      ? {
          suggestion: offered,
          edit: args.getComposerEditGeneration(),
          focus: args.getSendCompletionGeneration()
        }
      : null
  })
  const stillDrawn = (): MobileNativeChatPromptSuggestion | null => {
    const drawn = drawnRef.current
    const latest = latestRef.current
    return drawn &&
      drawn.edit === latest.getComposerEditGeneration() &&
      drawn.focus === latest.getSendCompletionGeneration() &&
      drawn.suggestion.isCurrent()
      ? drawn.suggestion
      : null
  }
  return {
    offered,
    accept: (pressed) => {
      if (pressed && stillDrawn() === pressed) {
        drawnRef.current = null
        latestRef.current.fill(pressed.text)
      }
    },
    dismiss: (pressed) => {
      if (pressed && drawnRef.current?.suggestion === pressed) {
        drawnRef.current = null
        dismissals.write(pressed.scope, pressed.id)
      }
    }
  }
}
