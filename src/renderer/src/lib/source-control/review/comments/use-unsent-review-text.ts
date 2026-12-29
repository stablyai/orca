import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { KeyedEntityStore } from '@/store/keyed-subscriptions/keyed-entity-store'
import type { GitHubPRReviewEvent } from '../../../../../../shared/github/pull-requests/pr-review-submission'

type UnsentReviewText = {
  body: string
  verdict: GitHubPRReviewEvent
  sending: boolean
  /** An image is on its way into the text; the body does not show it yet. */
  uploading?: boolean
  /** The saved text an edit started from. */
  original?: string
  /** Texts whose send failed, though the server may hold one of them. */
  unconfirmedBodies?: string[]
}

const EMPTY: UnsentReviewText = { body: '', verdict: 'COMMENT', sending: false }

// Session memory, like the New issue draft; its own store because it changes on every keystroke.
const unsentTexts = new KeyedEntityStore<UnsentReviewText>()

function read(key: string): UnsentReviewText {
  return unsentTexts.get(key) ?? EMPTY
}

function write(key: string, patch: Partial<UnsentReviewText>): void {
  unsentTexts.set(key, { ...read(key), ...patch })
}

function addUnconfirmedBody(key: string, body: string): void {
  const text = unsentTexts.get(key)
  if (text) {
    write(key, { unconfirmedBodies: [...new Set([...(text.unconfirmedBodies ?? []), body])] })
  }
}

export function unsentReviewTextKeys(prefix: string): string[] {
  return Array.from(unsentTexts.keys()).filter(
    (key) => key.startsWith(prefix) && hasUnsentReviewText(key)
  )
}

export function hasUnsentReviewText(key: string): boolean {
  const { body, sending } = read(key)
  return sending || Boolean(body.trim())
}

export function isSendingReviewText(key: string): boolean {
  return read(key).sending
}

export function discardUnsentReviewText(key: string): void {
  unsentTexts.delete(key)
}

/** Why: a verdict left without words must not wait, already picked, for the next visit. */
function discardBlankReviewText(key: string): void {
  const { body, sending, uploading, unconfirmedBodies } = read(key)
  if (!sending && !uploading && !unconfirmedBodies && !body.trim()) {
    unsentTexts.delete(key)
  }
}

export function discardBlankReviewTexts(keyPrefix: string): void {
  for (const key of unsentTexts.keys()) {
    if (key.startsWith(keyPrefix)) {
      discardBlankReviewText(key)
    }
  }
}

function discardLeftBlank(key: string): void {
  if (unsentTexts.keyListenerCount(key) === 0) {
    discardBlankReviewText(key)
  }
}

/** Resolves true once the text went out and nothing newer was typed over it. */
async function send(key: string, post: () => Promise<boolean>): Promise<boolean> {
  const { body, sending } = read(key)
  if (sending) {
    return false
  }
  write(key, { sending: true })
  let posted = false
  let sent = false
  try {
    posted = await post()
    sent = posted && read(key).body === body
  } finally {
    if (sent) {
      unsentTexts.delete(key)
    } else if (unsentTexts.has(key)) {
      // Text typed meanwhile continues from the text that just went out.
      write(key, {
        sending: false,
        ...(posted ? { original: body, unconfirmedBodies: undefined } : {})
      })
      discardLeftBlank(key)
    }
  }
  return sent
}

function useSubscribe(key: string) {
  return useCallback(
    (listener: () => void) => {
      const unsubscribe = unsentTexts.subscribeKey(key, listener)
      return () => {
        unsubscribe()
        discardLeftBlank(key)
      }
    },
    [key]
  )
}

export function useHasUnsentReviewText(key: string): boolean {
  return useSyncExternalStore(useSubscribe(key), () => unsentTexts.has(key))
}

/** One text box; its unsent text outlives the box. `edited` is false until something is typed. */
export function useUnsentReviewText(key: string) {
  const text = useSyncExternalStore(useSubscribe(key), () => read(key))
  const actions = useMemo(
    () => ({
      setBody: (body: string) => write(key, { body }),
      setEditedBody: (body: string, original: string) => write(key, { body, original }),
      addUnconfirmedBody: (body: string) => addUnconfirmedBody(key, body),
      setVerdict: (verdict: GitHubPRReviewEvent) => write(key, { verdict }),
      setUploading: (uploading: boolean) => {
        // A cancelled draft must not come back when its upload stops.
        if (unsentTexts.has(key)) {
          write(key, { uploading })
        }
      },
      send: (post: () => Promise<boolean>) => send(key, post),
      discardBlank: () => discardBlankReviewText(key),
      discard: () => unsentTexts.delete(key)
    }),
    [key]
  )
  return { ...text, edited: text !== EMPTY, ...actions }
}
