import { useState } from 'react'
import { useUnsentGitHubText } from './use-unsent-github-text'

/** Typed text outlives the Conversation tab; an untouched editor just closes with it. */
export function useGitHubDescriptionEdit(body: string) {
  const {
    body: unsent,
    original,
    edited,
    sending,
    setEditedBody,
    send,
    discard
  } = useUnsentGitHubText('description')
  const [startedHere, setStartedHere] = useState(false)
  // Text typed over an older description must not come back and hide the newer one.
  const current = edited && (startedHere || original === body)
  const draft = current ? unsent : body
  const close = (): void => {
    setStartedHere(false)
    discard()
  }

  return {
    draft,
    editing: startedHere || current,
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
      if (next === body) {
        discard()
      } else {
        setEditedBody(next, current ? (original ?? body) : body)
      }
    },
    close,
    save: async (post: (text: string) => Promise<void>, text = draft): Promise<void> => {
      if (text === body) {
        close()
        return
      }
      const sent = await send(async () => {
        await post(text)
        return true
      })
      if (sent) {
        setStartedHere(false)
      }
    }
  }
}
