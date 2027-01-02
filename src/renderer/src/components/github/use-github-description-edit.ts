import { useState } from 'react'
import type { GitHubDescriptionEdit } from '#shared/work-items/issue-mutation-types'
import { GitHubDescriptionNotSentError } from './github-work-item-edit-mutations'
import { useUnsentGitHubText } from './use-unsent-github-text'

/** Typed text outlives the Conversation tab; an untouched editor just closes with it. */
export function useGitHubDescriptionEdit(body: string, reviewKey?: string) {
  const {
    body: unsent,
    original,
    unconfirmedBodies,
    edited,
    sending,
    setEditedBody,
    addUnconfirmedBody,
    send,
    discard
  } = useUnsentGitHubText('description', reviewKey)
  const [startedHere, setStartedHere] = useState(false)
  const [reopened, setReopened] = useState(false)
  // Text typed over an older description must not come back and hide the newer one.
  const current = edited && (startedHere || reopened || original === body)
  // A sidebar revisit shows kept text, then reads again: a newer description must not take it away.
  const staysOpen = reviewKey !== undefined && current && unsent !== body
  if (reopened !== staysOpen) {
    setReopened(staysOpen)
  }
  const draft = current ? unsent : body
  const close = (): void => {
    setStartedHere(false)
    if (unconfirmedBodies) {
      // GitHub may hold the failed save, so the next one must still name it.
      setEditedBody(body, body)
    } else {
      discard()
    }
  }

  return {
    draft,
    editing: startedHere || (current && unsent !== body),
    startedHere,
    changed: draft !== body,
    saving: sending,
    start: () => {
      if (!current) {
        discard()
      }
      setStartedHere(true)
    },
    setDraft: (next: string) => {
      setStartedHere(true)
      if (next === body && !unconfirmedBodies) {
        discard()
      } else {
        setEditedBody(next, current ? (original ?? body) : body)
      }
    },
    close,
    save: async (
      post: (text: string, edit: GitHubDescriptionEdit) => Promise<void>,
      readDraft?: (original: string) => string
    ): Promise<void> => {
      const baseBody = original ?? body
      const text = draft === body ? body : (readDraft?.(baseBody) ?? draft)
      if (text === body) {
        close()
        return
      }
      const sent = await send(async () => {
        try {
          await post(text, { baseBody, unconfirmedBodies })
        } catch (error) {
          if (!(error instanceof GitHubDescriptionNotSentError)) {
            addUnconfirmedBody(text)
          }
          throw error
        }
        return true
      })
      if (sent) {
        setStartedHere(false)
      }
    }
  }
}
