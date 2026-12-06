export type ClaudeOpenedMessageIdDeps = {
  /** True when a prior acquisition already saved a source block under this id. */
  priorMessageId?: (sessionId: string, messageId: string) => boolean
  /** True only when a kept-reattach final frame is completing an unfollowed tail source block. */
  canResumeSavedBlock?: (
    sessionId: string,
    messageId: string,
    index: number,
    parentToolUseId: string | null,
    finalText: string
  ) => boolean
}

const MAX_OPENED_MESSAGE_IDS = 512
/** 512 KiB Bloom filter (4,194,304 bits, 7 hashes) allocated lazily past exact-set caps. */
export const CLAUDE_MESSAGE_ID_BLOOM_BYTES = 512 * 1024
const BLOOM_BIT_MASK = CLAUDE_MESSAGE_ID_BLOOM_BYTES * 8 - 1
const BLOOM_HASH_COUNT = 7

function hashId(value: string, seed: number): number {
  let hash = seed >>> 0
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 0x0100_0193) >>> 0
  }
  return hash >>> 0
}

export function addClaudeMessageIdBloom(filter: Uint8Array, value: string): void {
  const h1 = hashId(value, 0x811c_9dc5)
  const h2 = hashId(value, 0x9e37_79b9) | 1
  for (let i = 0; i < BLOOM_HASH_COUNT; i += 1) {
    const bit = (h1 + Math.imul(h2, i)) & BLOOM_BIT_MASK
    filter[bit >>> 3]! |= 1 << (bit & 7)
  }
}

export function hasClaudeMessageIdBloom(filter: Uint8Array, value: string): boolean {
  const h1 = hashId(value, 0x811c_9dc5)
  const h2 = hashId(value, 0x9e37_79b9) | 1
  for (let i = 0; i < BLOOM_HASH_COUNT; i += 1) {
    const bit = (h1 + Math.imul(h2, i)) & BLOOM_BIT_MASK
    if ((filter[bit >>> 3]! & (1 << (bit & 7))) === 0) {
      return false
    }
  }
  return true
}

/**
 * Bounded per-acquisition tracker of opened message ids. Keeps an exact FIFO window up to 512 ids,
 * spilling evicted ids into a fixed 512 KiB Bloom filter so old ids are never forgotten (0% false
 * negatives) while heap stays strictly O(1).
 */
export function createClaudeOpenedMessageIds() {
  const opened = new Set<string>()
  let evicted: Uint8Array | null = null

  const has = (id: string): boolean =>
    opened.has(id) || (evicted !== null && hasClaudeMessageIdBloom(evicted, id))

  return {
    has,
    add: (id: string): void => {
      if (has(id)) {
        return
      }
      if (opened.size >= MAX_OPENED_MESSAGE_IDS) {
        const oldest = opened.values().next().value!
        opened.delete(oldest)
        evicted ??= new Uint8Array(CLAUDE_MESSAGE_ID_BLOOM_BYTES)
        addClaudeMessageIdBloom(evicted, oldest)
      }
      opened.add(id)
    }
  }
}

export const MAX_EXACT_SAVED_SOURCE_BLOCKS = 2048

/** Collects saved `(sessionId, messageId)` source blocks, spilling to a fixed 512 KiB Bloom filter past `MAX_EXACT_SAVED_SOURCE_BLOCKS`. */
export function createClaudeSavedSourceBlockCollector() {
  const seen = new Set<string>()
  const entries: [sessionId: string, messageId: string][] = []
  let bloom: Uint8Array | null = null
  return {
    add: (sessionId: string, messageId: string): void => {
      const key = `${sessionId}\u0000${messageId}`
      if (bloom) {
        addClaudeMessageIdBloom(bloom, key)
        return
      }
      if (seen.has(key)) {
        return
      }
      if (seen.size < MAX_EXACT_SAVED_SOURCE_BLOCKS) {
        seen.add(key)
        entries.push([sessionId, messageId])
        return
      }
      bloom = new Uint8Array(CLAUDE_MESSAGE_ID_BLOOM_BYTES)
      for (const existing of seen) {
        addClaudeMessageIdBloom(bloom, existing)
      }
      seen.clear()
      entries.length = 0
      addClaudeMessageIdBloom(bloom, key)
    },
    finish: (): {
      savedSourceBlocks: [sessionId: string, messageId: string][]
      savedSourceBlocksBloom?: Uint8Array
    } =>
      bloom
        ? { savedSourceBlocks: [], savedSourceBlocksBloom: bloom }
        : { savedSourceBlocks: entries }
  }
}

/** Coordinates live opened-id tracking with saved prior-block protection and kept-replay claims. */
export function createClaudeSourceBlockClaims(deps: ClaudeOpenedMessageIdDeps = {}) {
  const opened = createClaudeOpenedMessageIds()
  const moved = new Map<string, Set<number>>()
  const recordMoved = (messageId: string, index: number): void => {
    const blocks = moved.get(messageId) ?? new Set<number>()
    blocks.add(index)
    moved.set(messageId, blocks)
  }
  return {
    openMessage: (sessionId: string, messageId: string | null) => {
      const liveReused = messageId !== null && (opened.has(messageId) || moved.has(messageId))
      const priorOnly =
        !liveReused && messageId !== null && deps.priorMessageId?.(sessionId, messageId) === true
      if (messageId) {
        opened.add(messageId)
      }
      return { reused: liveReused || priorOnly, priorOnly }
    },
    claimContinuation: (
      sessionId: string,
      messageId: string,
      index: number,
      parentToolUseId: string | null,
      text: string | undefined
    ): boolean => {
      if (opened.has(messageId) || moved.get(messageId)?.has(index)) {
        return false
      }
      if (
        deps.priorMessageId?.(sessionId, messageId) === true &&
        (text === undefined ||
          deps.canResumeSavedBlock?.(sessionId, messageId, index, parentToolUseId, text) !== true)
      ) {
        return false
      }
      recordMoved(messageId, index)
      return true
    },
    claimPriorResume: (
      sessionId: string,
      messageId: string,
      index: number,
      parentToolUseId: string | null,
      text: string | undefined
    ): boolean => {
      if (
        moved.get(messageId)?.has(index) ||
        text === undefined ||
        deps.canResumeSavedBlock?.(sessionId, messageId, index, parentToolUseId, text) !== true
      ) {
        return false
      }
      recordMoved(messageId, index)
      return true
    }
  }
}
