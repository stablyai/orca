import { useCallback, useMemo, useRef, useState } from 'react'
import { AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY } from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type {
  AgentSessionPromptSuggestion,
  AgentSessionSubscribeEvent
} from '../../../../../src/shared/agent-session/agent-session-wire'
import type { MobileNativeChatPromptSuggestion } from '../composer/suggestions/use-mobile-native-chat-prompt-suggestion-offer'

type Heard = { sessionKey: string; suggestion: AgentSessionPromptSuggestion | null }

/**
 * The host's suggestion as this chat's live read hears it. It offers one only after the current
 * read heard the host restate it, so a suggestion retained from an earlier read, a stored copy or
 * before a reconnect never shows.
 */
export function useMobileStructuredPromptSuggestion(args: {
  sessionKey: string | null
  /** A suggestion may show and be taken now. */
  shown: boolean
  /** An older page is loading; reopening the read to change the ask would drop it on its way. */
  loadingEarlier: boolean
  /** The reducer's copy, which history pages and snapshots keep across reads. */
  retained: AgentSessionPromptSuggestion | null | undefined
}): {
  offer: MobileNativeChatPromptSuggestion | null
  /** The live read's promptSuggestions ask, where the host takes it. */
  asks: (advertised: Promise<readonly string[]>) => Promise<boolean> | false
  heard: (event: AgentSessionSubscribeEvent) => void
  lost: () => void
} {
  const { sessionKey, shown, loadingEarlier, retained } = args
  // The ask follows `shown`, but waits for a loading page to land.
  const [asking, setAsking] = useState(shown)
  if (!loadingEarlier && asking !== shown) {
    setAsking(shown)
  }
  // Written as frames apply, so a tap rechecks against the newest one rather than the last render.
  const heardRef = useRef<Heard | null>(null)
  const [heardFor, setHeardFor] = useState<string | null>(null)
  const hear = useCallback((heard: Heard | null) => {
    heardRef.current = heard
    setHeardFor(heard?.sessionKey ?? null)
  }, [])
  const asks = useCallback(
    (advertised: Promise<readonly string[]>) =>
      asking &&
      advertised.then((capabilities) =>
        capabilities.includes(AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY)
      ),
    [asking]
  )
  const heard = useCallback(
    (event: AgentSessionSubscribeEvent) => {
      // The host restates its suggestion, or null, after each open that asked.
      if (sessionKey && event.type === 'batch' && event.promptSuggestion !== undefined) {
        hear({ sessionKey, suggestion: event.promptSuggestion })
      }
    },
    [hear, sessionKey]
  )
  const lost = useCallback(() => hear(null), [hear])
  const offer = useMemo((): MobileNativeChatPromptSuggestion | null => {
    if (!shown || !sessionKey || heardFor !== sessionKey || !retained) {
      return null
    }
    const { id, text } = retained
    return {
      scope: sessionKey,
      id,
      text,
      isCurrent: () =>
        heardRef.current?.sessionKey === sessionKey && heardRef.current.suggestion?.id === id
    }
  }, [shown, sessionKey, heardFor, retained])
  return { offer, asks, heard, lost }
}
