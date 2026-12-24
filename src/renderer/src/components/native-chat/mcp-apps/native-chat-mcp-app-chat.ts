import {
  createContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from 'react'
import { completeNativeChatStructuredUserAction } from '../composer/submit/native-chat-structured-user-action'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

export type NativeChatMcpAppChat = {
  /** Sends text as the person's next message, queued as the composer would; false when nothing was taken. */
  send: (text: string) => Promise<boolean>
  /** The chat waits on the person's answer, which a full-screen app would cover. */
  awaitingUser: boolean
}

export const NativeChatMcpAppChatContext = createContext<NativeChatMcpAppChat | null>(null)

// Chats showing paired-server permission cards, which are not the journal's prompts.
const askingChats = new Map<string, number>()
const askListeners = createListenerSet()
const countAsks = (sessionId: string, by: number): void => {
  const count = (askingChats.get(sessionId) ?? 0) + by
  void (count > 0 ? askingChats.set(sessionId, count) : askingChats.delete(sessionId))
  askListeners.notify()
}

/** While `showing`, the chat asks the person something a full-screen app would cover. */
export function useNativeChatMcpAppAsksShown(sessionId: string, showing: boolean): void {
  useEffect(() => {
    if (!showing) {
      return
    }
    countAsks(sessionId, 1)
    return () => countAsks(sessionId, -1)
  }, [sessionId, showing])
}

/** Whether the chat shows such a permission card. */
export function useNativeChatPairedAsksShown(sessionId: string | null): boolean {
  return useSyncExternalStore(
    askListeners.subscribe,
    () => sessionId !== null && askingChats.has(sessionId)
  )
}

/** Null without a transport: a chat that can't send, such as a resolved one, offers its apps nothing. */
export function useNativeChatMcpAppChat(
  transport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType,
  hostWork: { actionablePromptIds?: readonly string[] } | null | undefined,
  sessionId: string | null
): NativeChatMcpAppChat | null {
  const asks = useNativeChatPairedAsksShown(sessionId)
  const latest = useRef({ transport, agent })
  useLayoutEffect(() => {
    latest.current = { transport, agent }
  }, [agent, transport])
  const send = useCallback(async (text: string) => {
    const { transport, agent } = latest.current
    if (!transport) {
      return false
    }
    // A send that comes back before the agent has it (returned, dropped) was not sent; one that may
    // have reached it was. A queued message is the person's to keep or remove from here. Only a
    // send the chat created (not one handed to a chat still starting) reports how it settled.
    let created = false
    let reached: (sent: boolean) => void = () => {}
    const settled = new Promise<boolean>((resolve) => (reached = resolve))
    // The composer's draft is the person's own; this message never came from it.
    const admission = await transport.send(text, [], {
      callerKeepsText: true,
      onCreated: () => (created = true),
      onSettled: (outcome) => reached(outcome !== 'returned' && outcome !== 'dropped')
    })
    if (admission === false) {
      return false
    }
    completeNativeChatStructuredUserAction(
      agent,
      transport,
      admission === true ? transport.onSubmitted : undefined
    )
    return admission === 'queued' || !created || settled
  }, [])
  const awaitingUser = asks || (hostWork?.actionablePromptIds?.length ?? 0) > 0
  const sends = transport !== undefined
  return useMemo(() => (sends ? { send, awaitingUser } : null), [awaitingUser, send, sends])
}
