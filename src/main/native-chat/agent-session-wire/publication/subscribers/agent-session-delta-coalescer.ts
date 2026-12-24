import { appendWithinUtf8ByteLimit } from './agent-session-delta-prefix'
import { ownRetainedString } from '../../../../../shared/text/own-retained-string'

// Coalesce token deltas into text snapshots to reduce journal writes and subscriber frames.
// Flush text before lifecycle events so completion/approval rows cannot overtake preceding text.

export const AGENT_SESSION_DELTA_COALESCE_MS = 60

/** Bound accumulated legal deltas independently of input record admission. */
export const AGENT_SESSION_STREAMED_TEXT_MAX_BYTES = 16 * 1024 * 1024
export const AGENT_SESSION_STREAMED_TEXT_TOTAL_MAX_BYTES = 32 * 1024 * 1024
export { AGENT_SESSION_STREAMED_TEXT_TRUNCATION_MARKER } from './agent-session-delta-prefix'
export const AGENT_SESSION_MAX_STREAMS = 256
/** A stream's text is copied flat once per this many windows that added to it. */
const APPENDS_PER_COPY = 64

export type AgentSessionDeltaSnapshot = {
  text: string
  observedBytes: number
  truncated: boolean
}

export type AgentSessionDeltaCoalescerDeps = {
  /** Emit the complete snapshot, not the increment. */
  emit: (key: string, text: string, snapshot: AgentSessionDeltaSnapshot) => unknown
  /** Called before evicting a stream with unemitted text; defaults to `emit`. */
  onEvict?: (key: string, text: string, snapshot: AgentSessionDeltaSnapshot) => unknown
  /** False skips an accepted snapshot; emit reports actual sink refusal. */
  shouldEmit?: (key: string, textLength: number) => boolean
  windowMs?: number
  maxRetainedBytes?: number
  maxTotalRetainedBytes?: number
  maxStreams?: number
  /** Caller byte-bounds protected metadata; only ordinary streams use the count cap. */
  isProtected?: (key: string) => boolean
  schedule?: (run: () => void, ms: number) => () => void
}

export type AgentSessionDeltaCoalescer = {
  /** False means a retained stream could not flush to admit this key. */
  append: (key: string, delta: string) => boolean
  flush: (key: string) => boolean
  /** Lifecycle barriers flush every stream first. */
  flushAll: () => boolean
  /** Authoritative bodies supersede buffered text; drop it without emission. */
  forget: (key: string) => void
  dispose: () => void
  snapshot: (key: string) => AgentSessionDeltaSnapshot | null
  /** Whether `snapshot` would return one, without joining its text. */
  has: (key: string) => boolean
  /** Whether any stream's buffered length meets `test`, without joining text. */
  someLength: (test: (key: string, textLength: number) => boolean) => boolean
  /** The retained text, or undefined past `maxLength`; a longer text is never joined. */
  textWithin: (key: string, maxLength: number) => string | undefined
  /** The key's current stream, new each time one starts: until it is truncated, its text only
   *  grows. Undefined once truncated. */
  streamOf: (key: string) => object | undefined
  dirty: () => { key: string; snapshot: AgentSessionDeltaSnapshot }[]
  /** External writes satisfy the current snapshot until more text arrives. */
  markFlushed: (key: string) => void
}

function defaultSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export function createAgentSessionDeltaCoalescer(
  deps: AgentSessionDeltaCoalescerDeps
): AgentSessionDeltaCoalescer {
  const windowMs = deps.windowMs ?? AGENT_SESSION_DELTA_COALESCE_MS
  const schedule = deps.schedule ?? defaultSchedule
  const maxRetainedBytes = deps.maxRetainedBytes ?? AGENT_SESSION_STREAMED_TEXT_MAX_BYTES
  const maxTotalRetainedBytes =
    deps.maxTotalRetainedBytes ?? AGENT_SESSION_STREAMED_TEXT_TOTAL_MAX_BYTES
  const maxStreams = Math.max(1, deps.maxStreams ?? AGENT_SESSION_MAX_STREAMS)
  const streams = new Map<
    string,
    {
      chunks: string[]
      retainedBytes: number
      textLength: number
      observedBytes: number
      truncated: boolean
      dirty: boolean
      /** Text grew since the last actual emit (including windows skipped by shouldEmit). */
      unemitted: boolean
      /** Appends since the text was last copied flat. */
      links: number
      /** How many leading chunks are copies of their own, not raw deltas that may pin a larger string. */
      ownedChunks: number
    }
  >()
  let totalRetainedBytes = 0
  let cancelTimer: (() => void) | null = null
  const evictable = new Set<string>()

  const emitStream = (
    key: string,
    stream: Stream,
    target: AgentSessionDeltaCoalescerDeps['emit']
  ): boolean => {
    const text = joined(stream)
    const emitted = target(key, text, {
      text,
      observedBytes: stream.observedBytes,
      truncated: stream.truncated
    })
    if (emitted === false) {
      return false
    }
    stream.dirty = false
    stream.unemitted = false
    return true
  }

  const flushKey = (key: string): boolean => {
    const stream = streams.get(key)
    if (!stream?.dirty) {
      return true
    }
    if (deps.shouldEmit?.(key, stream.textLength) === false) {
      // A skipped window's deltas are kept as one copy, so they pin no larger string, without
      // copying the text before them: nothing reads it until a window is sent.
      ownTail(stream)
      stream.dirty = false
      return true
    }
    return emitStream(key, stream, deps.emit)
  }

  const evictKey = (key: string): boolean => {
    const stream = streams.get(key)
    if (!stream || (!stream.dirty && !stream.unemitted)) {
      return true
    }
    return emitStream(key, stream, deps.onEvict ?? deps.emit)
  }

  const scheduleFlush = (): void => {
    cancelTimer ??= schedule(() => {
      cancelTimer = null
      flushAll()
    }, windowMs)
  }

  type Stream = NonNullable<ReturnType<typeof streams.get>>
  // Keep the joined text so rereading an unchanged stream copies nothing. New text is appended to
  // it rather than copied with it: every window reads every stream, and copying a long reply each
  // time is garbage at the window rate. The appended text is its own copy, so it pins no larger
  // string, and every APPENDS_PER_COPY appends the text is copied flat, which bounds the chain.
  const joined = (stream: Stream): string => {
    const [head = '', ...added] = stream.chunks
    if (added.length === 0 && stream.ownedChunks > 0) {
      return head
    }
    stream.links = (stream.links + 1) % APPENDS_PER_COPY
    // The first read copies too: until then the text is the raw first delta.
    const text =
      stream.ownedChunks === 0 || stream.links === 0
        ? ownRetainedString(head + added.join(''))
        : head + ownRetainedString(added.join(''))
    stream.chunks = text ? [text] : []
    stream.ownedChunks = stream.chunks.length
    return text
  }

  const ownTail = (stream: Stream): void => {
    const owned = stream.ownedChunks
    if (owned < stream.chunks.length) {
      const tail = ownRetainedString(stream.chunks.slice(owned).join(''))
      stream.chunks.length = owned
      stream.chunks.push(tail)
      stream.ownedChunks = stream.chunks.length
    }
  }

  const flushAll = (): boolean => {
    cancelTimer?.()
    cancelTimer = null
    let emitted = true
    for (const key of streams.keys()) {
      emitted = flushKey(key) && emitted
    }
    if (!emitted) {
      scheduleFlush()
    }
    return emitted
  }

  return {
    append: (key, delta) => {
      if (delta.length === 0) {
        return true
      }
      let stream = streams.get(key)
      if (!stream) {
        // Flush before eviction so a new untrusted ID cannot erase observed output.
        while (!deps.isProtected?.(key) && evictable.size >= maxStreams) {
          const oldest = evictable.values().next().value
          if (oldest) {
            if (deps.isProtected?.(oldest)) {
              evictable.delete(oldest)
              continue
            }
            // Backpressure must retain observed text for retry.
            if (!evictKey(oldest)) {
              return false
            }
            const evicted = streams.get(oldest)
            if (evicted) {
              totalRetainedBytes -= evicted.retainedBytes
            }
            streams.delete(oldest)
            evictable.delete(oldest)
          }
          break
        }
        stream = {
          chunks: [],
          links: 0,
          ownedChunks: 0,
          retainedBytes: 0,
          textLength: 0,
          observedBytes: 0,
          truncated: false,
          dirty: false,
          unemitted: false
        }
        if (!deps.isProtected?.(key)) {
          evictable.add(key)
        }
      } else if (deps.isProtected?.(key)) {
        evictable.delete(key)
      }
      const deltaBytes = Buffer.byteLength(delta, 'utf8')
      stream.observedBytes += deltaBytes
      if (!stream.truncated) {
        const availableTotal = Math.max(0, maxTotalRetainedBytes - totalRetainedBytes)
        const streamLimit = Math.min(maxRetainedBytes, stream.retainedBytes + availableTotal)
        const next = appendWithinUtf8ByteLimit(
          stream.chunks,
          stream.retainedBytes,
          delta,
          deltaBytes,
          streamLimit
        )
        totalRetainedBytes += next.retainedBytes - stream.retainedBytes
        stream.textLength = next.truncated
          ? (next.chunks[0]?.length ?? 0)
          : stream.textLength + delta.length
        stream.chunks = next.chunks
        stream.ownedChunks = next.truncated ? 0 : stream.ownedChunks
        stream.retainedBytes = next.retainedBytes
        stream.truncated = next.truncated
        stream.dirty = true
        stream.unemitted = true
      }
      streams.set(key, stream)
      // Share one timer across streams to bound wakeups per window.
      scheduleFlush()
      return true
    },
    flush: flushKey,
    flushAll,
    forget: (key) => {
      const stream = streams.get(key)
      if (stream) {
        totalRetainedBytes -= stream.retainedBytes
        streams.delete(key)
        evictable.delete(key)
      }
    },
    dispose: () => {
      cancelTimer?.()
      cancelTimer = null
      streams.clear()
      evictable.clear()
      totalRetainedBytes = 0
    },
    has: (key) => streams.has(key),
    someLength: (test) => {
      for (const [key, stream] of streams) {
        if (test(key, stream.textLength)) {
          return true
        }
      }
      return false
    },
    // Truncation rewrites the tail with a marker, so a truncated stream promises no growth.
    streamOf: (key) => {
      const stream = streams.get(key)
      return stream?.truncated ? undefined : stream
    },
    textWithin: (key, maxLength) => {
      const stream = streams.get(key)
      return stream && stream.textLength <= maxLength ? joined(stream) : undefined
    },
    snapshot: (key) => {
      const stream = streams.get(key)
      return stream
        ? {
            text: joined(stream),
            observedBytes: stream.observedBytes,
            truncated: stream.truncated
          }
        : null
    },
    dirty: () =>
      [...streams].flatMap(([key, stream]) =>
        stream.dirty
          ? [
              {
                key,
                snapshot: {
                  text: joined(stream),
                  observedBytes: stream.observedBytes,
                  truncated: stream.truncated
                }
              }
            ]
          : []
      ),
    markFlushed: (key) => {
      const stream = streams.get(key)
      if (stream) {
        stream.dirty = false
        stream.unemitted = false
      }
    }
  }
}
