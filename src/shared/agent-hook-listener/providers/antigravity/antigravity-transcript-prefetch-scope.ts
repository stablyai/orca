import { stat } from 'node:fs/promises'
import type { HookListenerState } from '../../listener-state'
import { readLastUserPromptFromTranscriptAsync } from '../../transcript-lines'

export type AntigravityTranscriptOrigin = 'root' | 'child' | 'unknown'

export type AntigravityTranscriptPromptCacheEntry = {
  ino: number
  size: number
  mtimeMs: number
  prompt: string | undefined
}

export type AntigravityTranscriptCache = {
  origins: Map<string, 'root' | 'child'>
  prompts: Map<string, AntigravityTranscriptPromptCacheEntry>
}

const MAX_TRANSCRIPT_CACHE_ENTRIES = 256

function setBoundedCacheEntry<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.has(key)) {
    map.delete(key)
  } else if (map.size >= MAX_TRANSCRIPT_CACHE_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
  map.set(key, value)
}

export function classifyAntigravityTranscriptOrigin(
  firstRecord: unknown
): AntigravityTranscriptOrigin {
  if (typeof firstRecord !== 'object' || firstRecord === null) {
    return 'unknown'
  }
  if (
    'source' in firstRecord &&
    'type' in firstRecord &&
    firstRecord.source === 'USER_EXPLICIT' &&
    firstRecord.type === 'USER_INPUT'
  ) {
    return 'root'
  }
  if (
    'source' in firstRecord &&
    'type' in firstRecord &&
    firstRecord.source === 'SYSTEM' &&
    firstRecord.type === 'SYSTEM_MESSAGE'
  ) {
    return 'child'
  }
  return 'unknown'
}

export function rememberAntigravityTranscriptOrigin(
  state: HookListenerState,
  transcriptPath: string,
  origin: AntigravityTranscriptOrigin
): void {
  // Only cache settled origins so an empty or unflushed transcript is re-checked on the next hook.
  if (origin === 'root' || origin === 'child') {
    setBoundedCacheEntry(state.antigravityTranscriptCache.origins, transcriptPath, origin)
  }
}

export function classifyAndCacheAntigravityTranscriptOrigin(
  state: HookListenerState,
  transcriptPath: string,
  firstRecord: unknown
): AntigravityTranscriptOrigin {
  const origin = classifyAntigravityTranscriptOrigin(firstRecord)
  rememberAntigravityTranscriptOrigin(state, transcriptPath, origin)
  return origin
}

export function rememberAntigravityTranscriptPrompt(
  state: HookListenerState,
  transcriptPath: string,
  entry: AntigravityTranscriptPromptCacheEntry
): void {
  setBoundedCacheEntry(state.antigravityTranscriptCache.prompts, transcriptPath, entry)
}

export async function readAntigravityUserPromptWithStatCache(
  state: HookListenerState,
  transcriptPath: string,
  keepReading: () => boolean
): Promise<string | undefined> {
  const stats = await stat(transcriptPath).catch(() => undefined)
  if (!stats?.isFile() || !keepReading()) {
    return undefined
  }
  const cached = state.antigravityTranscriptCache.prompts.get(transcriptPath)
  if (
    cached &&
    cached.ino === stats.ino &&
    cached.size === stats.size &&
    cached.mtimeMs === stats.mtimeMs
  ) {
    return cached.prompt
  }
  // Why: Windows reports ino 0 on some network and FAT volumes, which proves nothing about file identity.
  const incremental =
    cached !== undefined && cached.ino !== 0 && cached.ino === stats.ino && stats.size > cached.size
  let hadError = false
  const found = await readLastUserPromptFromTranscriptAsync(
    transcriptPath,
    keepReading,
    incremental ? cached.size : undefined,
    () => {
      hadError = true
    }
  )
  const prompt = found ?? (incremental && !hadError ? cached.prompt : undefined)
  if (!hadError && keepReading()) {
    rememberAntigravityTranscriptPrompt(state, transcriptPath, {
      ino: stats.ino,
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      prompt
    })
  }
  return prompt
}

/** Antigravity transcript reads done off the event loop before a hook is normalized; sync readers use them instead of blocking. */
export type PrefetchedAntigravityTranscriptReads = {
  /** Set once the hook stopped waiting; a closed prefetch starts no further reads. */
  closed?: true
  origins: Map<string, AntigravityTranscriptOrigin>
  userPrompts: Map<string, string | undefined>
  /** Present only when the caller requested Stop-reply prefetching (e.g. relay spool replay). */
  stopReplies?: Map<string, string | undefined>
  sideConversationId?: string
}

let prefetched: PrefetchedAntigravityTranscriptReads | undefined

export function createPrefetchedAntigravityTranscriptReads(options?: {
  includeStopReply?: boolean
}): PrefetchedAntigravityTranscriptReads {
  return {
    origins: new Map(),
    userPrompts: new Map(),
    ...(options?.includeStopReply ? { stopReplies: new Map() } : {})
  }
}

export function withPrefetchedAntigravityTranscriptReads<T>(
  reads: PrefetchedAntigravityTranscriptReads | undefined,
  run: () => T
): T {
  const previous = prefetched
  prefetched = reads
  try {
    return run()
  } finally {
    prefetched = previous
  }
}

export function antigravityTranscriptReadsPrefetched(): boolean {
  return prefetched !== undefined
}

export function prefetchedAntigravityTranscriptOrigin(
  transcriptPath: string
): AntigravityTranscriptOrigin | undefined {
  return prefetched?.origins.get(transcriptPath)
}

export function prefetchedAntigravityUserPrompt(
  transcriptPath: string
): { prompt: string | undefined } | undefined {
  if (!prefetched) {
    return undefined
  }
  return { prompt: prefetched.userPrompts.get(transcriptPath) }
}

export function prefetchedAntigravityStopReply(
  transcriptPath: unknown
): { reply: string | undefined } | undefined {
  if (!prefetched?.stopReplies) {
    return undefined
  }
  return {
    reply:
      typeof transcriptPath === 'string' && transcriptPath.length > 0
        ? prefetched.stopReplies.get(transcriptPath)
        : undefined
  }
}

export function prefetchedAntigravitySideConversation(id: string | undefined): boolean {
  return id !== undefined && prefetched?.sideConversationId === id
}
