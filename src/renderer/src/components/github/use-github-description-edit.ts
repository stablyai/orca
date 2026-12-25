import { useState } from 'react'
import { useUnsentGitHubText } from './use-unsent-github-text'

/** Typed text outlives the Conversation tab; an untouched editor just closes with it. */
export function useGitHubDescriptionEdit(body: string) {
  const {
    body: unsent,
    edited,
    sending,
    setBody,
    send,
    discard
  } = useUnsentGitHubText('description')
  const [startedHere, setStartedHere] = useState(false)
  const draft = edited ? unsent : body
  const close = (): void => {
    setStartedHere(false)
    discard()
  }

  return {
    draft,
    editing: startedHere || edited,
    startedHere,
    changed: draft !== body,
    saving: sending,
    start: () => setStartedHere(true),
    setDraft: setBody,
    close,
    save: async (post: (draft: string) => Promise<void>): Promise<void> => {
      if (draft === body) {
        close()
        return
      }
      const sent = await send(async () => {
        await post(draft)
        return true
      })
      if (sent) {
        setStartedHere(false)
      }
    }
  }
}
