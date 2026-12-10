import { useEffect, useState } from 'react'
import { readTerminalClaudePromptSuggestionFrame } from '../../../../../src/shared/terminal/stream/terminal-claude-prompt-suggestion-frame'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

// The pane's PTY ended; its handle may name the next one a moment later.
const RESUBSCRIBE_AFTER_END_MS = 1000

/** A suggestion as a stream heard it, for the chat (host, pane, Claude session) that stream was opened for. */
type Heard = { scope: string; text: string | null }

/**
 * Claude's suggested next prompt in a terminal-driven chat, as the host reads it off the pane's own
 * screen; the phone's covered terminal gets no output to read. Asked only while `enabled`, on a
 * stream opened for this chat, so a new Claude session in the same pane opens a new one.
 */
export function useMobileTerminalClaudePromptSuggestion(args: {
  client: RpcClient | null
  /** The pane a terminal-driven Claude chat drives; null for any other chat. */
  handle: string | null
  /** The chat a suggestion belongs to: host, pane and Claude session. */
  scope: string
  enabled: boolean
}): string | null {
  const { client, handle, scope, enabled } = args
  const [heard, setHeard] = useState<Heard | null>(null)
  const [reopen, setReopen] = useState(0)
  useEffect(() => {
    if (!enabled || !client || !handle) {
      return
    }
    let ended = false
    let retry: ReturnType<typeof setTimeout> | null = null
    const close = client.subscribe(
      'terminal.subscribeClaudePromptSuggestion',
      { terminal: handle },
      (raw) => {
        const frame = readTerminalClaudePromptSuggestionFrame(raw)
        if (!frame || ended) {
          return
        }
        if (frame.type === 'suggestion') {
          setHeard({ scope, text: frame.text })
          return
        }
        ended = true
        setHeard(null)
        // An ended stream reopens; a refused or failed one stays down until the chat is shown again
        // or reconnects.
        if (frame.type === 'end') {
          retry = setTimeout(() => setReopen((count) => count + 1), RESUBSCRIBE_AFTER_END_MS)
        }
      }
    )
    return () => {
      ended = true
      if (retry) {
        clearTimeout(retry)
      }
      close()
      setHeard(null)
    }
  }, [client, enabled, handle, reopen, scope])
  // Gone once it may no longer be asked for, before the stream's cleanup runs; until a reopened
  // stream speaks, what the last one heard belongs to another chat.
  return enabled && heard?.scope === scope ? heard.text : null
}
