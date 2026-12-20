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
function holdNativeChatComposerDraft(paneKey: string, draft: string): boolean {
  // A paste still saving or not saved has no file yet for its token to name: the draft stays in the composer.
  if (nativeChatPastedTextAdmission(paneKey, draft) !== null) {
    return false
  }
  const submitted = readNativeChatComposerDraft(paneKey)
  holdNativeChatSend(
    paneKey,
    serializeNativeChatAgentReferences(draft, submitted.document, submitted.pastedTextFiles)
  )
  return true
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
 *  for a draft sent while the agent is gone (false: the draft must stay in the composer). */
export function useDeliverNativeChatHeldSends(
  paneKey: string,
  blocked: boolean,
  send: (retry: { text: string }) => boolean
): (draft: string) => boolean {
  const held = useNativeChatHeldSends(paneKey)
  // A send the composer refused waits for the next block-and-return, so a refusal cannot spin.
  const stalled = useRef(false)
  // A paste still saving in the composer refuses every send; its end is a return too.
  const pasteWait = useRef<(() => void) | null>(null)
  const [pastesSettled, setPastesSettled] = useState(0)
  const endPasteWait = useCallback(() => {
    pasteWait.current?.()
    pasteWait.current = null
  }, [])
  useEffect(() => endPasteWait, [endPasteWait, paneKey])
  useEffect(() => {
    if (blocked) {
      stalled.current = false
      endPasteWait()
      return
    }
    if (held.length === 0 || stalled.current) {
      return
    }
    const texts = takeNativeChatHeldSends(paneKey)
    const unsent = texts.filter((text) => !send({ text }))
    if (unsent.length > 0) {
      stalled.current = true
      // A paste saving, or one that failed until the user removes or repairs it, refuses every send.
      if (nativeChatPastedTextAdmission(paneKey) !== null) {
        endPasteWait()
        pasteWait.current = subscribeToNativeChatComposerDraft(paneKey, () => {
          if (nativeChatPastedTextAdmission(paneKey) === null) {
            endPasteWait()
            stalled.current = false
            setPastesSettled((count) => count + 1)
          }
        })
      }
      heldByPane.set(paneKey, unsent)
      notify()
    }
  }, [blocked, held, paneKey, send, pastesSettled, endPasteWait])
  return useCallback((draft: string) => holdNativeChatComposerDraft(paneKey, draft), [paneKey])
}
