import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import {
  registerLiveCallBridge,
  type LiveCallComposerBridge
} from '../../../live/live-call-bridges'

type LiveCallComposerVia = {
  structuredTransport?: NativeChatStructuredComposerTransport
  sendPty: (retry: { text: string }) => boolean
  isWorking: boolean
  interrupt: () => void
  handle: RefObject<NativeChatComposerHandle | null>
}

/**
 * Lets a call send through this composer's own send and Stop, whichever agent the chat runs.
 * `available` is false for composers a call cannot talk through: an edit, a launch prompt.
 */
export function useLiveCallComposerBridge(
  scopeKey: string,
  available: boolean,
  via: LiveCallComposerVia
): void {
  const latest = useRef({ via, scopeKey })
  useLayoutEffect(() => {
    latest.current = { via, scopeKey }
  })
  useEffect(() => {
    if (!available) {
      return
    }
    // Why: a composer whose scope changes in place holds this registration until its cleanup runs,
    // and must not send, stop or type for the new scope's chat in between.
    const own = (): LiveCallComposerVia | null =>
      latest.current.scopeKey === scopeKey ? latest.current.via : null
    const bridge: LiveCallComposerBridge = {
      // Spoken words go as a plain message: never a slash command, and the typed draft stays.
      send: async (text) => {
        const current = own()
        if (!current) {
          return false
        }
        const { structuredTransport, sendPty } = current
        if (!structuredTransport) {
          return sendPty({ text })
        }
        const sent = await structuredTransport.send(text, [])
        if (sent !== false) {
          structuredTransport.onSubmitted?.()
        }
        return sent
      },
      isWorking: () => own()?.isWorking ?? false,
      interrupt: () => own()?.interrupt(),
      keepText: (text) => own()?.handle.current?.insertTypedText(text, { dictated: true }) ?? false
    }
    return registerLiveCallBridge(scopeKey, () => bridge)
  }, [scopeKey, available])
}
