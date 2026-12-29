import { useMemo, useRef, useState } from 'react'
import type { LinkPeekRetry, LinkPeekRetryState } from './link-peek-retry-context'

/** The key that retries a card's failed lookup while its link has focus. */
export function useLinkPeekRetryKey(retryKey: string | undefined): {
  /** Handed to the card, which reports its lookup here; null without a retry key. */
  retry: LinkPeekRetry | null
  failed: boolean
  onKeyDown: (event: React.KeyboardEvent) => void
  onKeyUp: (event: React.KeyboardEvent) => void
  release: () => void
} {
  const lookup = useRef<LinkPeekRetryState>({ status: 'idle' })
  const held = useRef(false)
  const [failed, setFailed] = useState(false)
  const retry = useMemo(
    () =>
      retryKey
        ? {
            key: retryKey,
            report: (next: LinkPeekRetryState) => {
              lookup.current = next
              setFailed(next.status === 'failed')
            }
          }
        : null,
    [retryKey]
  )
  const onKeyDown = (event: React.KeyboardEvent): void => {
    const state = lookup.current
    if (
      !retryKey ||
      event.key.toLowerCase() !== retryKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return
    }
    // A press the card took stays the card's through its last repeat, even once the retry
    // has answered; otherwise the repeats would type into the item's draft.
    if (state.status === 'idle' && !(held.current && event.repeat)) {
      return
    }
    // The key is the card's while it has failed or is retrying: it must not reach the page
    // (the item pane types it into its draft). A held key retries once, not on every repeat.
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) {
      held.current = true
    }
    if (state.status === 'failed' && !event.repeat) {
      state.retry()
    }
  }
  const release = (): void => {
    held.current = false
  }
  const onKeyUp = (event: React.KeyboardEvent): void => {
    if (retryKey && event.key.toLowerCase() === retryKey) {
      release()
    }
  }
  return { retry, failed, onKeyDown, onKeyUp, release }
}
