import { useState } from 'react'
import type { GitHubDescriptionEdit } from '../../../../shared/work-items/issue-mutation-types'
import { GitHubDescriptionNotSentError } from './github-work-item-edit-mutations'
import { useUnsentGitHubText } from './use-unsent-github-text'

/** Typed text outlives the Conversation tab; an untouched editor just closes with it. */
export function useGitHubDescriptionEdit(body: string) {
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
  } = useUnsentGitHubText('description')
  const [startedHere, setStartedHere] = useState(false)
  // Text typed over an older description must not come back and hide the newer one.
  const current = edited && (startedHere || original === body)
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
      post: (draft: string, edit: GitHubDescriptionEdit) => Promise<void>
    ): Promise<void> => {
      if (draft === body) {
        close()
        return
      }
      const sent = await send(async () => {
        try {
          await post(draft, { baseBody: original ?? body, unconfirmedBodies })
        } catch (error) {
          if (!(error instanceof GitHubDescriptionNotSentError)) {
            addUnconfirmedBody(draft)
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
