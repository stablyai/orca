import { useEffect, useMemo, useRef, useState } from 'react'
import { readTerminalClaudePromptSuggestionFrame } from '../../../../../src/shared/terminal/stream/terminal-claude-prompt-suggestion-frame'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileNativeChatPromptSuggestion } from '../composer/suggestions/use-mobile-native-chat-prompt-suggestion-offer'

// The pane's PTY ended; its handle may name the next one a moment later.
const RESUBSCRIBE_AFTER_END_MS = 1000

/** A suggestion as a stream heard it, for the chat (host, pane, Claude session) that stream was opened for. */
type Heard = { scope: string; text: string }

/**
 * Claude's suggested next prompt in a terminal-driven chat, as the host reads it off the pane's own
 * screen; the phone's covered terminal gets no output to read. Asked only while `enabled`, on a
 * stream opened for this chat, so a new Claude session in the same pane opens a new one. A tap holds
 * only while this chat's stream still offers the same suggestion.
 */
export function useMobileTerminalClaudePromptSuggestion(args: {
  client: RpcClient | null
  /** The pane a terminal-driven Claude chat drives; null for any other chat. */
  handle: string | null
  /** The chat a suggestion belongs to: host, pane and Claude session. Dismissals hold per chat. */
  scope: string
  /** The host's stamp for the turn that just ended, which the suggestion follows; absent when unknown. */
  turnEndedAt: number | undefined
  enabled: boolean
}): MobileNativeChatPromptSuggestion | null {
  const { client, handle, scope, turnEndedAt, enabled } = args
  // Written as frames land, so a tap rechecks against the newest one rather than the last render.
  const heardRef = useRef<Heard | null>(null)
  const [heard, setHeard] = useState<Heard | null>(null)
  const [reopen, setReopen] = useState(0)
  useEffect(() => {
    if (!enabled || !client || !handle) {
      return
    }
    let ended = false
    let retry: ReturnType<typeof setTimeout> | null = null
    const hear = (next: Heard | null): void => {
      heardRef.current = next
      setHeard(next)
    }
    const close = client.subscribe(
      'terminal.subscribeClaudePromptSuggestion',
      { terminal: handle },
      (raw) => {
        const frame = readTerminalClaudePromptSuggestionFrame(raw)
        if (!frame || ended) {
          return
        }
        if (frame.type !== 'suggestion') {
          ended = true
          hear(null)
          // A refused or failed stream stays down until the chat is shown again or reconnects.
          if (frame.type === 'end') {
            retry = setTimeout(() => setReopen((count) => count + 1), RESUBSCRIBE_AFTER_END_MS)
          }
          return
        }
        hear(frame.text === null ? null : { scope, text: frame.text })
      }
    )
    return () => {
      ended = true
      if (retry) {
        clearTimeout(retry)
      }
      close()
      hear(null)
    }
  }, [client, enabled, handle, reopen, scope])
  return useMemo(() => {
    // Gone once it may no longer be asked for, before the stream's cleanup runs; until a reopened
    // stream speaks, what the last one heard belongs to another chat.
    if (!enabled || !heard || heard.scope !== scope) {
      return null
    }
    return {
      scope,
      // A repaint, a reopened stream or another client keeps it, so a dismissal holds; the same
      // text after a later turn is new. Without the host's turn stamp, the words alone name it.
      id: turnEndedAt !== undefined ? `turn:${turnEndedAt}:${heard.text}` : `text:${heard.text}`,
      text: heard.text,
      isCurrent: () => heardRef.current === heard
    }
  }, [enabled, heard, scope, turnEndedAt])
}
