import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft
} from '../../drafts/native-chat-composer-draft-store'
import { serializeNativeChatAgentReferences } from '../../composer/pickers/native-chat-agent-reference-send'
import { nativeChatPastedTextAdmission } from '../../paste/native-chat-composer-pasted-text-references'

const EMPTY: readonly string[] = []
const heldByPane = new Map<string, readonly string[]>()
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
  heldByPane.set(paneKey, [...(heldByPane.get(paneKey) ?? EMPTY), text])
  notify()
}

/** Holds the composer's draft as it would be sent: serialized before the caller clears it, since clearing drops
 *  the pasted-text files its tokens name. */
function holdNativeChatComposerDraft(paneKey: string, draft: string): void {
  const submitted = readNativeChatComposerDraft(paneKey)
  holdNativeChatSend(
    paneKey,
    serializeNativeChatAgentReferences(draft, submitted.document, submitted.pastedTextFiles)
  )
}

/** Goes ahead of the messages waiting now: a restart's history prompt, which they build on. */
export function prependNativeChatHeldSend(paneKey: string, text: string): void {
  if (text.trim() === '') {
    return
  }
  heldByPane.set(paneKey, [text, ...(heldByPane.get(paneKey) ?? EMPTY)])
  notify()
}

/** Takes back one held message, as a refused restart does with its history prompt. */
export function removeNativeChatHeldSend(paneKey: string, text: string): void {
  const held = heldByPane.get(paneKey) ?? EMPTY
  const at = held.indexOf(text)
  if (at === -1) {
    return
  }
  const rest = held.filter((_, index) => index !== at)
  if (rest.length === 0) {
    heldByPane.delete(paneKey)
  } else {
    heldByPane.set(paneKey, rest)
  }
  notify()
}

export function discardNativeChatHeldSends(paneKey: string): void {
  if (heldByPane.delete(paneKey)) {
    notify()
  }
}

function takeNativeChatHeldSends(paneKey: string): readonly string[] {
  const held = heldByPane.get(paneKey) ?? EMPTY
  if (held.length > 0) {
    heldByPane.delete(paneKey)
    notify()
  }
  return held
}

export function useNativeChatHeldSends(paneKey: string): readonly string[] {
  const read = useCallback(() => heldByPane.get(paneKey) ?? EMPTY, [paneKey])
  return useSyncExternalStore(subscribe, read, read)
}

/** Sends the held messages, in order, once the agent is back and the composer can write again; returns the hold
 *  for a draft sent while the agent is gone. */
export function useDeliverNativeChatHeldSends(
  paneKey: string,
  blocked: boolean,
  send: (retry: { text: string }) => boolean
): (draft: string) => void {
  const held = useNativeChatHeldSends(paneKey)
  // A send the composer refused waits for the next block-and-return, so a refusal cannot spin.
  const stalled = useRef(false)
  // A paste still saving in the composer refuses every send; its end is a return too.
  const [waitingOnPaste, setWaitingOnPaste] = useState(false)
  useEffect(() => {
    if (blocked) {
      stalled.current = false
      setWaitingOnPaste(false)
      return
    }
    if (held.length === 0 || stalled.current) {
      return
    }
    const texts = takeNativeChatHeldSends(paneKey)
    const unsent = texts.filter((text) => !send({ text }))
    if (unsent.length > 0) {
      stalled.current = true
      setWaitingOnPaste(nativeChatPastedTextAdmission(paneKey) === 'saving')
      heldByPane.set(paneKey, unsent)
      notify()
    }
  }, [blocked, held, paneKey, send, waitingOnPaste])
  useEffect(() => {
    if (!waitingOnPaste) {
      return undefined
    }
    const recheck = (): void => {
      if (nativeChatPastedTextAdmission(paneKey) !== 'saving') {
        stalled.current = false
        setWaitingOnPaste(false)
      }
    }
    const unsubscribe = subscribeToNativeChatComposerDraft(paneKey, recheck)
    // The paste may have finished before this subscribed.
    recheck()
    return unsubscribe
  }, [paneKey, waitingOnPaste])
  return useCallback((draft: string) => holdNativeChatComposerDraft(paneKey, draft), [paneKey])
}
