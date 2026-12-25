import { useCallback, useRef } from 'react'
import { useNativeChatViewState } from '../pane/ownership/native-chat-view-memory'
import type { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'

type Respond = ReturnType<typeof useStructuredAgentSession>['respond']
type PromptItem = Parameters<Respond>[0]

const responding = new Set<string>()
const promptKey = (item: PromptItem): string => `${item.itemId}:${item.revision}`

async function runHeldResponse(
  scoped: string,
  respond: Respond,
  item: PromptItem,
  response: Parameters<Respond>[1],
  release: () => void
): ReturnType<Respond> {
  try {
    const result = await respond(item, response)
    if (result === null) {
      release()
    }
    return result
  } catch (error) {
    release()
    throw error
  } finally {
    responding.delete(scoped)
  }
}

/** Hold from response press until refusal; acceptance keeps the hold until the host retires the prompt to prevent duplicate responses. */
export function useStructuredPromptResponseHold(
  respond: Respond,
  scope?: string
): {
  respond: Respond
  holds: (item: PromptItem) => boolean
} {
  // Kept with the tab, so a view released mid-response still blocks a second response when it returns.
  const [heldKey, setHeldKey] = useNativeChatViewState<string | null>(
    scope ? `prompt-response-hold:${scope}` : 'prompt-response-hold',
    null
  )
  const pending = useRef<string | null>(null)
  const holdingRespond = useCallback<Respond>(
    async (item, response) => {
      const key = promptKey(item)
      const scoped = JSON.stringify([scope, key])
      if (scope && (responding.has(scoped) || pending.current === key || heldKey === key)) {
        return null
      }
      if (scope) {
        responding.add(scoped)
      }
      pending.current = key
      setHeldKey(key)
      const release = (): void => {
        if (pending.current === key) {
          pending.current = null
        }
        setHeldKey((held) => (held === key ? null : held))
      }
      return runHeldResponse(scoped, respond, item, response, release)
    },
    [respond, setHeldKey, scope, heldKey]
  )
  return { respond: holdingRespond, holds: (item) => heldKey === promptKey(item) }
}
