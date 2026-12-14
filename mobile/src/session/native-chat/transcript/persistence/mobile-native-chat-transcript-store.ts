import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { setBoundedScopeCacheEntry } from '#shared/native-chat/input/composer/native-chat-scope-cache'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { encodeNativeChatTranscriptIdentity } from '#shared/native-chat/transcript/messages/native-chat-transcript-retention'
import type { StructuredAgentSessionState } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'
import { decodeDeviceStoreValue } from '../../../../device-store/device-store-value-codec'
import { readPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  resolveMobileNativeChat,
  type MobileNativeChatTab
} from '../../conversation/mobile-native-chat-eligibility'
import { isRecord } from '#shared/validation/record'
import { parseJsonOrNull } from '#shared/json/parse-json-or-null'

// Bump when a stored shape changes: other versions read as a miss.
// 2: structured copies hold subagents' rows; a v1 copy holds the chat agent's own, and resuming at its cursor would never fetch the rest.
export const STORED_TRANSCRIPT_VERSION = 2
// Decoded copies this document keeps of what the store holds, so a remount skips the read.
const MAX_KNOWN_TRANSCRIPTS = 8

export type StoredTerminalChatTranscript = {
  kind: 'terminal'
  savedAt: number
  messages: NativeChatMessage[]
  hasMore: boolean
  beforeOffset: number | null
}

// Only the journal: what the agent is doing now comes from the live read.
export type StoredStructuredJournal = Pick<
  StructuredAgentSessionState,
  'epoch' | 'cursor' | 'fence' | 'items' | 'submissions' | 'hasOlder'
>

export type StoredStructuredChatTranscript = {
  kind: 'structured'
  savedAt: number
  journal: StoredStructuredJournal
  /** The host sent every agent's rows; without it the copy may lack subagents' rows below its cursor. */
  allAgentRows?: true
}

export type StoredChatTranscript = StoredTerminalChatTranscript | StoredStructuredChatTranscript

export function terminalChatTranscriptIdentity(
  sourceIdentity: string,
  agent: string | null,
  sessionId: string | null,
  transcriptPath: string | null
): string {
  return encodeNativeChatTranscriptIdentity([sourceIdentity, agent, sessionId, transcriptPath])
}

export function structuredChatTranscriptIdentity(
  sourceIdentity: string,
  sessionId: string | null
): string {
  return encodeNativeChatTranscriptIdentity([sourceIdentity, sessionId])
}

function listIn(json: string): readonly unknown[] {
  const list = parseJsonOrNull(json)
  return Array.isArray(list) ? list : []
}

/** The paired computer whose store keeps a chat's copy: its identity starts with the source, which names it. */
export function chatIdentityHostId(identity: string): string {
  const [source] = listIn(identity)
  if (typeof source !== 'string') {
    return ''
  }
  const [hostId] = listIn(source)
  // A group's source is its `hostBotsKey`.
  return typeof hostId === 'string' ? hostId : (source.split('\n')[0] ?? '')
}

/** The identity a stored tab's chat reads under, or null when the tab names no chat. */
export function storedTabChatTranscriptIdentity(
  hostId: string,
  worktreeId: string,
  tab: MobileNativeChatTab,
  // The boot read assumes readable: priming a copy for a chat that can't open yet costs one key.
  transcriptReadable = true
): string | null {
  const resolution = resolveMobileNativeChat(tab, transcriptReadable)
  if (!resolution) {
    return null
  }
  const source = encodeNativeChatTranscriptIdentity([hostId, worktreeId])
  return tab.type === 'agent-session'
    ? structuredChatTranscriptIdentity(source, resolution.sessionId)
    : terminalChatTranscriptIdentity(
        source,
        resolution.agent,
        resolution.sessionId,
        resolution.transcriptPath
      )
}

// Identities carry worktree paths and transcript paths, so the key is a hash; the store already fences hosts.
export function chatTranscriptStoreKey(identity: string): string {
  return `transcript:${bytesToHex(sha256(identity))}`
}

function readStoredValue(raw: string): StoredChatTranscript | null {
  const value = decodeDeviceStoreValue(raw)
  if (!isRecord(value) || value.v !== STORED_TRANSCRIPT_VERSION) {
    return null
  }
  const { stored } = value
  if (!isRecord(stored) || typeof stored.savedAt !== 'number') {
    return null
  }
  if (stored.kind === 'terminal' && Array.isArray(stored.messages)) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this page wrote the value under this version, and the store seals it.
    return stored as StoredTerminalChatTranscript
  }
  if (
    stored.kind === 'structured' &&
    isRecord(stored.journal) &&
    Array.isArray(stored.journal.items)
  ) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    return stored as StoredStructuredChatTranscript
  }
  return null
}

// Evicting a decoded copy must never retire an unrelated read in flight.
const pending = new Map<string, Promise<StoredChatTranscript | null>>()
const settled = new Map<string, StoredChatTranscript | null>()

/** Records what the store now holds for a chat, as a write leaves it. */
export function rememberStoredChatTranscript(
  identity: string,
  stored: StoredChatTranscript | null
): void {
  pending.delete(identity)
  setBoundedScopeCacheEntry(settled, identity, stored, MAX_KNOWN_TRANSCRIPTS)
}

function storeAvailable(identity: string): boolean {
  return readPageDeviceStore(chatIdentityHostId(identity))?.available() === true
}

/** Reads several chats of one computer in one store call, as the first paint does for the active tab. */
export function primeStoredChatTranscripts(identities: readonly string[]): Promise<void> {
  const store = identities[0] ? readPageDeviceStore(chatIdentityHostId(identities[0])) : null
  const unread = identities.filter((identity) => !settled.has(identity) && !pending.has(identity))
  if (!store?.available() || unread.length === 0) {
    return Promise.resolve()
  }
  const keys = unread.map(chatTranscriptStoreKey)
  // The bridge only times out lost replies for requests with a signal.
  const load = () =>
    store.read('cache', keys, new AbortController().signal).then(
      (result) => (result.status === 'ok' ? result.values : null),
      () => null
    )
  // Retry a failed read once. Only a successful read can establish a missing copy.
  const read = load().then((values) => values ?? load())
  unread.forEach((identity, at) => {
    const value = read.then((values) => {
      // A write landed while this read was waiting.
      if (pending.get(identity) !== value) {
        return settled.get(identity) ?? null
      }
      if (values === null) {
        pending.delete(identity)
        return null
      }
      const raw = values[at]
      const stored = raw ? readStoredValue(raw) : null
      rememberStoredChatTranscript(identity, stored)
      return stored
    })
    pending.set(identity, value)
  })
  return read.then(() => undefined)
}

/** The stored copy when this document already holds the answer; undefined while unread. */
export function peekStoredChatTranscript(
  identity: string
): StoredChatTranscript | null | undefined {
  if (!storeAvailable(identity)) {
    return null
  }
  return settled.has(identity) ? (settled.get(identity) ?? null) : undefined
}

/** Readers of one chat share the same pending lookup. */
export function readStoredChatTranscript(identity: string): Promise<StoredChatTranscript | null> {
  if (!storeAvailable(identity)) {
    return Promise.resolve(null)
  }
  if (settled.has(identity)) {
    return Promise.resolve(settled.get(identity) ?? null)
  }
  if (!pending.has(identity)) {
    void primeStoredChatTranscripts([identity])
  }
  return pending.get(identity) ?? Promise.resolve(null)
}
