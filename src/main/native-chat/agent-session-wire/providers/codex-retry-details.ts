import { CODEX_CAPACITY_MESSAGE } from '#shared/agent-status/output/codex-native-notice'

// Codex reports end of stream and a server Close frame separately.
export function isCodexPrematureStreamClose(details: string | undefined): boolean {
  return (
    details === 'stream disconnected before completion: stream closed before response.completed' ||
    details ===
      'stream disconnected before completion: websocket closed by server before response.completed'
  )
}

const CODEX_TRANSPORT_DROP_DETAILS: ReadonlySet<string> = new Set([
  'stream disconnected before completion: idle timeout waiting for SSE',
  'stream disconnected before completion: idle timeout waiting for websocket',
  'stream disconnected before completion: idle timeout sending websocket request',
  'stream disconnected before completion: websocket closed'
])

/** Transport drops with dynamic tails (connect, socket I/O, SSE body read); other `stream disconnected` retries are left unclassified (server failures or transport text with no stable prefix). */
const CODEX_TRANSPORT_DROP_PREFIXES: readonly string[] = [
  'Connection failed:',
  'stream disconnected before completion: IO error:',
  'stream disconnected before completion: Transport error: network error:'
]

/** Overload errors (codex-rs protocol/src/error.rs) that notify_stream_error rewraps as a status-less disconnect. */
const CODEX_OVERLOAD_DETAILS: ReadonlySet<string> = new Set([
  CODEX_CAPACITY_MESSAGE,
  'Policy-restricted capacity is unavailable. Please try again later.',
  'We’re currently experiencing high demand, which may cause temporary errors.',
  "We're currently experiencing high demand, which may cause temporary errors."
])

/** Codex reports every retry as responseStreamDisconnected, so only its error text proves a dropped connection. */
export function isCodexConnectionFailure(details: string): boolean {
  return (
    isCodexPrematureStreamClose(details) ||
    CODEX_TRANSPORT_DROP_DETAILS.has(details) ||
    CODEX_TRANSPORT_DROP_PREFIXES.some((prefix) => details.startsWith(prefix))
  )
}

export function isCodexServerOverloaded(details: string): boolean {
  return CODEX_OVERLOAD_DETAILS.has(details)
}
