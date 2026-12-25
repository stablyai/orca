import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { parseAgentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { claudePromptUuidForSubmission } from '../../../claude/structured/lifecycle/claude-structured-session-id'
import { JOURNAL_KEY_BATCH_KEYS, journalKeyBatch } from './journal-key-batches'

export const JOURNAL_HISTORY_ITEMS_LIMIT = 4_096
const JOURNAL_HISTORY_ITEMS_BYTES = 16 * 1024 * 1024

export type JournalHistoryItem = {
  key: string
  canonicalItemId: string
  item: AgentJournalRenderItem | null
  removed: boolean
  openedTurnIds?: readonly string[]
}

export type JournalHistoryItemSource = {
  canonicalItemId: (key: string) => string
  item: (key: string) => AgentJournalRenderItem | null
  presentationRemoved: (key: string) => boolean
  turnsOpenedBy: (key: string) => Iterable<string>
}

export type JournalHistoryReadOptions = { includeOpeners?: boolean; signal?: AbortSignal }
export type JournalHistoryPrompt = { uuid: string; itemId: string }

export type JournalHistoryItemsPageRequest = {
  /** A leading slice of main's pending keys in first-discovery order (see `journalKeyBatch`). */
  keys: readonly string[]
  /** How many leading `keys` were requested by name and expand their openers; discovered keys never do. */
  openers: number
  /** Observation bytes still allowed: the whole-observation cap less what main already received. */
  remainingBytes: number
}

export type JournalHistoryItemsPage = {
  /** Answers for the leading `items.length` keys, one per key, in order. */
  items: readonly JournalHistoryItem[]
  /** Each entry's JSON size in UTF-8, measured once by the reader. */
  bytes: readonly number[]
}

const JOURNAL_HISTORY_ITEMS_PAGE_BYTES = 2 * 2 ** 20
/** Room around the entries: up to 1,024 commas and eight-digit `bytes`, plus the envelope. */
const JOURNAL_HISTORY_ITEMS_PAGE_RESERVE = 64 * 1024
const JOURNAL_HISTORY_ITEMS_PAGE_ENTRY_BYTES =
  JOURNAL_HISTORY_ITEMS_PAGE_BYTES - JOURNAL_HISTORY_ITEMS_PAGE_RESERVE

const MALFORMED_REQUEST = 'journal history-items request is malformed'
const MALFORMED_PAGE = 'journal reader answered a malformed history-items page'

/**
 * One snapshot's answers for a leading slice of `keys`, within a ~2 MiB page; a lone larger entry
 * still goes whole, bounded by `remainingBytes`. Main owns the traversal; this keeps no state.
 */
export function readJournalHistoryItemsPage(
  source: JournalHistoryItemSource,
  { keys, openers, remainingBytes }: JournalHistoryItemsPageRequest
): JournalHistoryItemsPage {
  if (
    !Array.isArray(keys) ||
    keys.length < 1 ||
    keys.length > JOURNAL_KEY_BATCH_KEYS ||
    !keys.every((key) => typeof key === 'string') ||
    !Number.isInteger(openers) ||
    openers < 0 ||
    openers > keys.length ||
    !Number.isInteger(remainingBytes) ||
    remainingBytes < 0 ||
    remainingBytes > JOURNAL_HISTORY_ITEMS_BYTES
  ) {
    throw new Error(MALFORMED_REQUEST)
  }
  const items: JournalHistoryItem[] = []
  const bytes: number[] = []
  let used = 0
  for (const [index, key] of keys.entries()) {
    const canonicalItemId = source.canonicalItemId(key)
    const item = source.item(canonicalItemId)
    const openedTurnIds =
      index < openers && item?.body.kind === 'message' && item.body.role === 'user'
        ? [...source.turnsOpenedBy(canonicalItemId)]
        : undefined
    const entry = {
      key,
      canonicalItemId,
      item,
      removed: source.presentationRemoved(key),
      ...(openedTurnIds ? { openedTurnIds } : {})
    }
    const size = Buffer.byteLength(JSON.stringify(entry))
    if (items.length > 0 && used + size > JOURNAL_HISTORY_ITEMS_PAGE_ENTRY_BYTES) {
      break
    }
    if (used + size > remainingBytes) {
      throw new Error('history-workspace-too-large')
    }
    used += size
    items.push(entry)
    bytes.push(size)
  }
  return { items, bytes }
}

/**
 * One bounded observation of the named rows and their saved placement dependencies, read in pages
 * that may come from different snapshots; catch-up commits still check the cursor they planned on.
 * Every discovery wave costs its own round trip, so the only hard bound is one call per queued key:
 * 4,096, as the 4,097th is refused before it is read.
 */
export async function collectJournalHistoryItems(
  itemIds: readonly string[],
  { includeOpeners, signal }: JournalHistoryReadOptions,
  readPage: (
    request: JournalHistoryItemsPageRequest,
    signal?: AbortSignal
  ) => Promise<JournalHistoryItemsPage>
): Promise<JournalHistoryItem[]> {
  signal?.throwIfAborted()
  const queue = [...new Set(itemIds)]
  const seen = new Set(queue)
  const requested = queue.length
  // The cap holds for the whole observation: past it, nothing is returned.
  const tooLarge = () => {
    if (seen.size > JOURNAL_HISTORY_ITEMS_LIMIT) {
      throw new Error('history-workspace-too-large')
    }
  }
  const discover = (key: string) => {
    if (!seen.has(key)) {
      seen.add(key)
      queue.push(key)
      tooLarge()
    }
  }
  tooLarge()
  const result: JournalHistoryItem[] = []
  let observed = 0
  for (let next = 0; next < queue.length;) {
    const keys = journalKeyBatch(queue, next)
    const openers = includeOpeners ? Math.max(0, Math.min(keys.length, requested - next)) : 0
    const page = await readPage(
      { keys, openers, remainingBytes: JOURNAL_HISTORY_ITEMS_BYTES - observed },
      signal
    )
    assertHistoryItemsPage(page, keys, openers)
    for (const [index, entry] of page.items.entries()) {
      const size = page.bytes[index]!
      observed += size
      if (observed > JOURNAL_HISTORY_ITEMS_BYTES) {
        throw new Error('history-workspace-too-large')
      }
      result.push(entry)
      discover(entry.canonicalItemId)
      for (const turnItemId of entry.openedTurnIds ?? []) {
        discover(turnItemId)
      }
      if (entry.item?.turnScope?.kind === 'turn') {
        discover(entry.item.turnScope.turnItemId)
      }
      if (entry.item?.body.kind === 'turn' && entry.item.body.userItemId) {
        discover(entry.item.body.userItemId)
      }
    }
    next += page.items.length
  }
  return result
}

/** A reply crosses a worker boundary, so its shape is checked before main trusts its progress. */
function assertHistoryItemsPage(
  page: JournalHistoryItemsPage,
  keys: readonly string[],
  openers: number
): void {
  const reply: unknown = page
  if (typeof reply !== 'object' || reply === null || !('items' in reply) || !('bytes' in reply)) {
    throw new Error(MALFORMED_PAGE)
  }
  const { items, bytes } = reply
  if (
    !Array.isArray(items) ||
    !Array.isArray(bytes) ||
    items.length < 1 ||
    items.length > keys.length ||
    bytes.length !== items.length ||
    !items.every((entry: unknown, index) =>
      historyEntryAnswers(entry, keys[index], bytes[index], index < openers)
    )
  ) {
    throw new Error(MALFORMED_PAGE)
  }
}

function historyEntryAnswers(
  entry: unknown,
  key: string | undefined,
  size: unknown,
  opens: boolean
): boolean {
  if (
    typeof entry !== 'object' ||
    entry === null ||
    !('key' in entry) ||
    !('canonicalItemId' in entry)
  ) {
    return false
  }
  const opened = 'openedTurnIds' in entry ? entry.openedTurnIds : undefined
  return (
    entry.key === key &&
    typeof entry.canonicalItemId === 'string' &&
    typeof size === 'number' &&
    Number.isSafeInteger(size) &&
    size >= 2 &&
    (opened === undefined ||
      (opens &&
        Array.isArray(opened) &&
        opened.length <= JOURNAL_HISTORY_ITEMS_LIMIT &&
        opened.every((turnItemId: unknown) => typeof turnItemId === 'string')))
  )
}

/** A source group retains only its named observation, never a chat-wide projection. */
export function createJournalHistoryItems() {
  const entries = new Map<string, JournalHistoryItem>()
  const sizes = new Map<string, number>()
  const openers = new Map<string, readonly string[]>()
  let bytes = 0
  return {
    adopt(items: readonly JournalHistoryItem[]) {
      for (const entry of items) {
        // Measured here, not trusted from the reader: callers hold these entries and can change them.
        const size = Buffer.byteLength(JSON.stringify(entry))
        bytes += size - (sizes.get(entry.key) ?? 0)
        sizes.set(entry.key, size)
        entries.set(entry.key, entry)
        if (entry.openedTurnIds) {
          openers.set(entry.canonicalItemId, entry.openedTurnIds)
        }
        if (entries.size > JOURNAL_HISTORY_ITEMS_LIMIT || bytes > JOURNAL_HISTORY_ITEMS_BYTES) {
          throw new Error('history-workspace-too-large')
        }
      }
    },
    clear() {
      entries.clear()
      sizes.clear()
      openers.clear()
      bytes = 0
    },
    canonicalItemId: (key: string): string => entries.get(key)?.canonicalItemId ?? key,
    item: (key: string): AgentJournalRenderItem | null => entries.get(key)?.item ?? null,
    itemBody: (key: string): AgentJournalItemBody | null => entries.get(key)?.item?.body ?? null,
    presentationRemoved: (key: string): boolean => entries.get(key)?.removed ?? false,
    openedTurnIds: (key: string): readonly string[] => openers.get(key) ?? []
  }
}

export type JournalHistoryItems = ReturnType<typeof createJournalHistoryItems>

/** Lost acknowledgements can still name a native submission by its deterministic prompt UUID. */
export function readClaudeHistoryPrompts(
  userItemIds: Iterable<string>,
  sessionId: string,
  uuids: readonly string[]
): JournalHistoryPrompt[] {
  if (uuids.length > JOURNAL_HISTORY_ITEMS_LIMIT) {
    throw new Error('history-workspace-too-large')
  }
  const wanted = new Set(uuids)
  const result: JournalHistoryPrompt[] = []
  if (!wanted.size) {
    return result
  }
  for (const itemId of userItemIds) {
    if (parseAgentJournalItemKey(itemId)?.provider !== 'orca') {
      continue
    }
    const uuid = claudePromptUuidForSubmission(sessionId, itemId)
    if (wanted.has(uuid)) {
      result.push({ uuid, itemId })
    }
  }
  return result
}
