import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { z } from 'zod'
import { REVIEW_COMMENT_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { GITHUB_PR_REVIEW_EVENTS } from '#shared/github/pull-requests/pr-review-submission'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { subscribeToNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  readNativeChatDraftCache,
  writeNativeChatDraftCache
} from '@/store/native-chat/drafts/native-chat-draft-views'
import { KeyedEntityStore } from '@/store/keyed-subscriptions/keyed-entity-store'
import type { GitHubPRReviewEvent } from '#shared/github/pull-requests/pr-review-submission'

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

// Its own store because it changes on every keystroke; `savedReviewTextKey` texts outlive a restart.
const unsentTexts = new KeyedEntityStore<UnsentReviewText>()

const SavedReviewText = lazyZodSchema(() =>
  z.object({
    body: z.string(),
    verdict: z.enum(GITHUB_PR_REVIEW_EVENTS),
    original: z.string().optional(),
    unconfirmedBodies: z.array(z.string()).optional()
  })
)

/** A box whose unsent text is kept with chat's drafts. `item` names host, repository and number. */
export function savedReviewTextKey(item: string | null, box: string): string {
  return item ? `${REVIEW_COMMENT_DRAFT_SCOPE_PREFIX}${item}\0${box}` : box
}

function isSaved(key: string): boolean {
  return key.startsWith(REVIEW_COMMENT_DRAFT_SCOPE_PREFIX)
}

function savedForm(text: UnsentReviewText | undefined): string {
  if (!text?.body.trim() && !text?.unconfirmedBodies) {
    return ''
  }
  const { body, verdict, original, unconfirmedBodies } = text
  return JSON.stringify({ body, verdict, original, unconfirmedBodies })
}

/** Takes over text that loads late, and what another window typed or sent. */
function followSaved(key: string): void {
  const saved = readNativeChatDraftCache(key)
  const text = unsentTexts.get(key)
  if (saved === savedForm(text)) {
    return
  }
  const { sending, uploading } = text ?? EMPTY
  try {
    unsentTexts.set(key, { ...SavedReviewText.parse(JSON.parse(saved)), sending, uploading })
  } catch {
    if (sending || uploading) {
      unsentTexts.set(key, { ...EMPTY, sending, uploading })
    } else {
      unsentTexts.delete(key)
    }
  }
}

function subscribeToSaved(key: string): () => void {
  return isSaved(key)
    ? subscribeToNativeChatComposerDraft(key, () => followSaved(key))
    : () => undefined
}

function read(key: string): UnsentReviewText {
  return unsentTexts.get(key) ?? EMPTY
}

function write(key: string, patch: Partial<UnsentReviewText>): void {
  const text = { ...read(key), ...patch }
  unsentTexts.set(key, text)
  if (isSaved(key)) {
    writeNativeChatDraftCache(key, savedForm(text))
  }
}

function forget(key: string): void {
  unsentTexts.delete(key)
  if (isSaved(key)) {
    writeNativeChatDraftCache(key, '')
  }
}

function addUnconfirmedBody(key: string, body: string): void {
  const text = unsentTexts.get(key)
  if (text) {
    write(key, { unconfirmedBodies: [...new Set([...(text.unconfirmedBodies ?? []), body])] })
  }
}

export function hasUnsentReviewText(key: string): boolean {
  const { body, sending } = read(key)
  return sending || Boolean(body.trim())
}

export function isSendingReviewText(key: string): boolean {
  return read(key).sending
}

export function discardUnsentReviewText(key: string): void {
  forget(key)
}

/** Why: a verdict left without words must not wait, already picked, for the next visit. */
function discardBlankReviewText(key: string): void {
  const { body, sending, uploading, unconfirmedBodies } = read(key)
  if (!sending && !uploading && !unconfirmedBodies && !body.trim()) {
    forget(key)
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
  // The box can close while its send runs.
  const unfollow = subscribeToSaved(key)
  let posted = false
  let sent = false
  try {
    posted = await post()
    sent = posted && read(key).body === body
  } finally {
    unfollow()
    if (sent) {
      forget(key)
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
      const unfollow = subscribeToSaved(key)
      if (isSaved(key)) {
        followSaved(key)
      }
      return () => {
        unfollow()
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
      discard: () => forget(key)
    }),
    [key]
  )
  return { ...text, edited: text !== EMPTY, ...actions }
}
