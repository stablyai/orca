// Slash-command feedback and transcript boundaries stay separate from optimistic user-send pruning.

import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { setBoundedScopeCacheEntry } from '../../../../../../../shared/native-chat/input/composer/native-chat-scope-cache'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { NativeChatLiveSession } from '../read/native-chat-live-session-contract'

/** Local slash-command feedback replaces user-turn echoes for commands dispatched into the TUI. */
export type NativeChatCommandMarker = {
  id: string
  command: string
  sentAt: number
  /** For `/clear`: hides transcript rows up to this time; null when no row had one. */
  clearsThrough: number | null
  /** What the host answered, for a command the agent never saw. */
  output?: string
}

export type NativeChatCommandMarkerScope = {
  paneKey: string
  agent: string
  sessionId: string | null
}

/** The transcript as read when a command is sent. */
export type NativeChatCommandMarkerTranscript = Pick<
  NativeChatLiveSession,
  'messages' | 'readPhase'
> & {
  /** True when another machine's clock stamps the rows. */
  remote: boolean
}

const COMMAND_MARKER_LIMIT = 8
const commandMarkerCache = new Map<string, NativeChatCommandMarker[]>()
let commandMarkerCounter = 0

function commandMarkerScopeKey(scope: NativeChatCommandMarkerScope): string {
  return `${scope.paneKey}\0${scope.agent}\0${scope.sessionId ?? ''}`
}

export function readCommandMarkerCache(
  scope: NativeChatCommandMarkerScope
): NativeChatCommandMarker[] {
  return [...(commandMarkerCache.get(commandMarkerScopeKey(scope)) ?? [])]
}

export function appendCommandMarkerCache(
  scope: NativeChatCommandMarkerScope,
  command: string,
  transcript: NativeChatCommandMarkerTranscript,
  output?: string
): NativeChatCommandMarker[] {
  const sentAt = Date.now()
  commandMarkerCounter += 1
  const key = commandMarkerScopeKey(scope)
  const earlier = commandMarkerCache.get(key) ?? []
  // Cache feedback across native/TUI remounts because slash commands create no transcript turn.
  const next = [
    ...earlier,
    {
      id: `${sentAt}-${commandMarkerCounter}`,
      command,
      sentAt,
      clearsThrough: isClearCommand(command) ? clearBoundary(transcript, sentAt, earlier) : null,
      ...(output === undefined ? {} : { output })
    }
  ].slice(-COMMAND_MARKER_LIMIT)
  // Bound scope keys as well as per-scope markers; changing session ids would otherwise grow the cache forever.
  setBoundedScopeCacheEntry(commandMarkerCache, key, next)
  return [...next]
}

function isClearCommand(command: string): boolean {
  return command.trim().toLowerCase().split(/\s+/)[0] === '/clear'
}

function clearBoundary(
  { messages, readPhase, remote }: NativeChatCommandMarkerTranscript,
  sentAt: number,
  earlier: readonly NativeChatCommandMarker[]
): number | null {
  if (!remote) {
    return sentAt
  }
  // Until the read settles, rows may be missing, so send time is the only bound that covers them.
  let latest = readPhase === 'ready' ? null : sentAt
  // Earlier boundaries carry over, since the marker limit drops the markers that set them.
  const boundaries = [
    ...messages.map((message) => message.timestamp),
    ...earlier.map((marker) => marker.clearsThrough)
  ]
  for (const boundary of boundaries) {
    if (boundary !== null && (latest === null || boundary > latest)) {
      latest = boundary
    }
  }
  return latest
}

export function applyCommandMarkerBoundaries(
  messages: readonly NativeChatMessage[],
  markers: readonly NativeChatCommandMarker[]
): NativeChatMessage[] {
  let clearSentAt: number | null = null
  let clearsThrough: number | null = null
  for (const marker of markers) {
    if (isClearCommand(marker.command)) {
      clearSentAt = Math.max(clearSentAt ?? marker.sentAt, marker.sentAt)
      // Max, not last: a /clear that finds an empty transcript must not undo an earlier one.
      if (marker.clearsThrough !== null) {
        clearsThrough = Math.max(clearsThrough ?? marker.clearsThrough, marker.clearsThrough)
      }
    }
  }
  if (clearSentAt === null) {
    return messages as NativeChatMessage[]
  }
  // Hide pre-clear history immediately while the TUI asynchronously replaces or truncates its transcript.
  return messages.filter((message) => {
    // The launch prompt's synthetic row is stamped here, not by the transcript's host.
    const boundary = message.source === 'transcript' ? clearsThrough : clearSentAt
    return message.timestamp !== null && (boundary === null || message.timestamp > boundary)
  })
}

/** Use system asides without harness-noise prefixes; host-answered commands show their answer instead of Ran. */
export function commandMarkersAsMessages(
  markers: readonly NativeChatCommandMarker[],
  t: Translate = translate
): NativeChatMessage[] {
  return markers.map((marker) => ({
    id: `command:${marker.id}`,
    role: 'system' as const,
    // Why: a host answer is one sentence, so it reads as the aside it replaces, not a grid.
    blocks: [
      {
        type: 'text' as const,
        text:
          marker.output ??
          t('components.native-chat.commandMarker.ran', 'Ran {{command}}', {
            command: marker.command
          })
      }
    ],
    timestamp: marker.sentAt,
    source: 'scrape' as const
  }))
}
