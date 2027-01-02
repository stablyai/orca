import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'

/** One held message; its identity, not its text, is what a withdrawal removes. `gated` holds it, and all behind it,
 *  until its restart runs. */
type HeldSend = { readonly text: string; readonly gated?: true }

const EMPTY: readonly HeldSend[] = []
/** A refused send (a session option still being applied) is tried again this much later, not in a loop. */
const REFUSED_RETRY_MS = 2_000
const heldByPane = new Map<string, readonly HeldSend[]>()
/** The restart-with-history prompt each pane holds, kept with the queue so it outlives the chat's remounts. */
const historyPromptByPane = new Map<string, HeldSend>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Keeps a message typed while the chat's agent is gone; it goes, once, when the agent is back. */
export function holdNativeChatSend(paneKey: string, text: string): void {
  if (text.trim() === '') {
    return
  }
  heldByPane.set(paneKey, [...(heldByPane.get(paneKey) ?? EMPTY), { text }])
  notify()
}

/** Puts a restart's history prompt ahead of whatever waits now, leaving the rest of the queue as the user left it;
 *  it replaces the pane's earlier one if that is still unsent. Nothing goes until the restart releases it. */
export function holdNativeChatHistoryPrompt(paneKey: string, text: string): void {
  withdrawNativeChatHistoryPrompt(paneKey)
  const prompt: HeldSend = { text, gated: true }
  historyPromptByPane.set(paneKey, prompt)
  heldByPane.set(paneKey, [prompt, ...(heldByPane.get(paneKey) ?? EMPTY)])
  notify()
}

/** The restart runs: the pane's history prompt, and the queue behind it, may go. */
export function releaseNativeChatHistoryPrompt(paneKey: string): void {
  const prompt = historyPromptByPane.get(paneKey)
  const held = heldByPane.get(paneKey) ?? EMPTY
  if (!prompt?.gated || !held.includes(prompt)) {
    return
  }
  const released = { text: prompt.text }
  historyPromptByPane.set(paneKey, released)
  heldByPane.set(
    paneKey,
    held.map((send) => (send === prompt ? released : send))
  )
  notify()
}

/** Removes the pane's history prompt if still unsent; a no-op once it was sent or discarded. */
export function withdrawNativeChatHistoryPrompt(paneKey: string): void {
  const prompt = historyPromptByPane.get(paneKey)
  historyPromptByPane.delete(paneKey)
  const held = heldByPane.get(paneKey) ?? EMPTY
  if (prompt && held.includes(prompt)) {
    heldByPane.set(
      paneKey,
      held.filter((send) => send !== prompt)
    )
    notify()
  }
}

export function discardNativeChatHeldSends(paneKey: string): void {
  historyPromptByPane.delete(paneKey)
  if (heldByPane.delete(paneKey)) {
    notify()
  }
}

function takeNativeChatHeldSends(paneKey: string): readonly HeldSend[] {
  const held = heldByPane.get(paneKey) ?? EMPTY
  const gate = held.findIndex((send) => send.gated)
  const ready = gate === -1 ? held : held.slice(0, gate)
  if (ready.length > 0) {
    if (gate === -1) {
      heldByPane.delete(paneKey)
    } else {
      heldByPane.set(paneKey, held.slice(gate))
    }
    notify()
  }
  return ready
}

export function useNativeChatHeldSends(paneKey: string): readonly HeldSend[] {
  const read = useCallback(() => heldByPane.get(paneKey) ?? EMPTY, [paneKey])
  return useSyncExternalStore(subscribe, read, read)
}

/** Sends the held messages, in order, once the agent is back and the composer can write again. */
export function useDeliverNativeChatHeldSends(
  paneKey: string,
  blocked: boolean,
  send: (retry: { text: string }) => boolean
): void {
  const held = useNativeChatHeldSends(paneKey)
  // The latest sender, read when a send runs: a draft edit replaces it and must not restart the retry pause.
  const sendNow = useEffectEvent(send)
  // A send the composer refused (a session option still applying) is tried again after a pause or the next
  // block-and-return, so it cannot spin.
  const stalled = useRef(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (blocked) {
      stalled.current = false
      return undefined
    }
    if (held.length === 0) {
      return undefined
    }
    if (!stalled.current) {
      const sends = takeNativeChatHeldSends(paneKey)
      // In order: once one is refused, the rest wait behind it.
      const refused = sends.findIndex(({ text }) => !sendNow({ text }))
      if (refused === -1) {
        return undefined
      }
      stalled.current = true
      heldByPane.set(paneKey, [...sends.slice(refused), ...(heldByPane.get(paneKey) ?? EMPTY)])
      notify()
    }
    const timer = setTimeout(() => {
      stalled.current = false
      setRetry((count) => count + 1)
    }, REFUSED_RETRY_MS)
    return () => clearTimeout(timer)
  }, [blocked, held, paneKey, retry])
}
