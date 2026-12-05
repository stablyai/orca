import type {
  ProviderRelayKeepSpec,
  ProviderRelayKeptLine,
  ProviderRelayOutstandingRequest,
  ProviderRelayRecord
} from '../protocol/daemon-provider-relay-protocol'
import { readProviderRelayKeepSpec } from './provider-relay-keep-spec'

/** Kept lines share the record's memory budget with held requests; past these one is dropped. */
const MAX_KEPT_LINE_CHARS = 1024 * 1024
const MAX_KEPT_CHARS = 2 * 1024 * 1024
/** Markers name a message kind, which comes before its payload; only a bounded head is scanned. */
const MARKER_SCAN_CHARS = 64 * 1024
/** Client requests awaited for keeping or listing; a client that never gets answers can't grow the map. */
const MAX_AWAITED_REQUESTS = 64
const MAX_PER_SESSION_AWAITED = 256

function extractLineSessionId(line: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(line)
    if (typeof parsed !== 'object' || parsed === null || !('params' in parsed)) {
      return undefined
    }
    const { params } = parsed
    if (typeof params !== 'object' || params === null || !('sessionId' in params)) {
      return undefined
    }
    return typeof params.sessionId === 'string' && params.sessionId.length > 0
      ? params.sessionId
      : undefined
  } catch {
    return undefined
  }
}

/** `since`: the last agent line's seq when the request was written. */
type AwaitedRequest = ProviderRelayOutstandingRequest & {
  keep: boolean
  outstanding: boolean
  evict: boolean
  since: number
  /** The request itself, kept once the agent accepts it. */
  request?: string
}
type AnsweredRequest = ProviderRelayOutstandingRequest & { seq: number; since: number }

function commonPrefix(values: readonly string[]): string {
  let prefix = values[0] ?? ''
  for (const value of values) {
    while (!value.startsWith(prefix)) {
      prefix = prefix.slice(0, -1)
    }
  }
  return prefix
}

/**
 * Session state a relay keeps for the next attach, as `relaySpawn` named it: the latest answer to
 * each named client request, the latest agent line matching each marker, and the named requests
 * still unanswered (or answered within the next replay). It outlives the agent's exit, so an
 * agent that ended while no app was attached still opens and hands its last output on.
 */
export class ProviderRelayKeptState {
  private spec: ProviderRelayKeepSpec | null = null
  /** What every marker starts with: a line is searched once for it, not once per marker. */
  private markerPrefix = ''
  /** Client requests named by the keep spec, by key, until answered. */
  private readonly awaited = new Map<string, AwaitedRequest>()
  /** Per outstanding-tracked method, the latest one answered and the seq of its answer. */
  private readonly answered = new Map<string, AnsweredRequest>()
  /** `a:<method>` or `l:<marker>` (suffixed with `:<sessionId>` when `perSession`) → latest line. */
  private readonly kept = new Map<string, ProviderRelayRecord>()
  /** Per-session kept names for O(k) eviction on `session/close`. */
  private readonly sessionKeys = new Map<string, Set<string>>()
  chars = 0
  private lastAgentSeq = 0
  /** The attaching app asked for kept lines (its first reattach); any other attach drops them. */
  sendOnAttach = false

  configure(spec: unknown): void {
    this.spec = readProviderRelayKeepSpec(spec)
    this.markerPrefix = commonPrefix(this.spec?.lines ?? [])
  }

  /** The quoted methods the spec answers itself; a held line naming none needs no parse. */
  get replyMethods(): string[] {
    return Object.keys(this.spec?.replies ?? {}).map((method) => JSON.stringify(method))
  }

  /** The fixed answer the spec gives an agent request, if any. */
  reply(method: string): unknown {
    const replies = this.spec?.replies
    return replies && Object.hasOwn(replies, method) ? replies[method] : undefined
  }

  /** An answer this state waits for may be on any line. */
  get awaiting(): boolean {
    return this.awaited.size > 0
  }

  /** Kept lines in seq order, sent on attach before held requests. */
  records(): ProviderRelayRecord[] {
    return this.sendOnAttach ? [...this.kept.values()].sort((a, b) => a.seq - b.seq) : []
  }

  /** The kept lines an attach sends and their names, taken together: a line kept while the attach
   *  awaits would otherwise be named in its reply but never sent as kept. */
  snapshot(): { records: ProviderRelayRecord[]; lines: ProviderRelayKeptLine[] } {
    return { records: this.records(), lines: this.lines() }
  }

  /** Which kept seq answers to which name. */
  lines(): ProviderRelayKeptLine[] {
    return this.sendOnAttach
      ? [...this.kept].map(([name, record]) => ({ seq: record.seq, name }))
      : []
  }

  /** The kept lines an attach sent (by default, the current ones), and requests the agent still owes or answered after
   *  `afterSeq` (so the answer is in this replay), oldest first; empty ones are left out. A request
   *  whose every line is in the replay says so: a replayed turn then reads as the live one did. */
  attachDetails(
    afterSeq: number,
    kept = this.lines()
  ): {
    kept?: ProviderRelayKeptLine[]
    outstanding?: ProviderRelayOutstandingRequest[]
    launchNote?: string
  } {
    const outstanding = [
      ...[...this.answered.values()]
        .filter((request) => request.seq > afterSeq)
        .map(({ id, method, sessionId, since }) => ({
          id,
          method,
          ...(sessionId ? { sessionId } : {}),
          answered: true as const,
          ...(since >= afterSeq ? { replayedWhole: true as const } : {})
        })),
      ...[...this.awaited.values()]
        .filter((request) => request.outstanding)
        .map(({ id, method, sessionId, since }) => ({
          id,
          method,
          ...(sessionId ? { sessionId } : {}),
          ...(since >= afterSeq ? { replayedWhole: true as const } : {})
        }))
    ]
    return {
      ...(kept.length > 0 ? { kept } : {}),
      ...(outstanding.length > 0 ? { outstanding } : {}),
      ...(this.spec?.note === undefined ? {} : { launchNote: this.spec.note })
    }
  }

  /** Keeps the line under each marker it names. */
  observeAgentLine(record: ProviderRelayRecord): void {
    this.lastAgentSeq = record.seq
    if (!this.spec || this.spec.lines.length === 0) {
      return
    }
    const { line } = record
    const head = line.length > MARKER_SCAN_CHARS ? line.slice(0, MARKER_SCAN_CHARS) : line
    const { lines } = this.spec
    const prefix = this.markerPrefix
    const matched = !prefix
      ? lines.filter((marker) => head.includes(marker))
      : (() => {
          // Only the first: the update's own kind precedes its payload, which may quote another's.
          const at = head.indexOf(prefix)
          return at === -1 ? [] : lines.filter((marker) => head.startsWith(marker, at))
        })()
    if (matched.length === 0) {
      return
    }
    const sid = this.spec.perSession ? extractLineSessionId(line) : undefined
    matched.forEach((marker) => this.keep(marker, record, sid))
  }

  /** A client request the spec names, awaited by its id key. */
  observeRequest(
    key: string | null,
    id: unknown,
    method: string,
    line: string,
    sessionId?: string
  ): void {
    const keep = this.spec?.answers.includes(method) === true
    const outstanding = this.spec?.outstanding.includes(method) === true
    const request = this.spec?.requests?.includes(method) === true
    const evict =
      this.spec?.perSession === true && method === 'session/close' && sessionId !== undefined
    if (
      !key ||
      !(keep || outstanding || request || evict) ||
      (typeof id !== 'number' && typeof id !== 'string')
    ) {
      return
    }
    const limit = this.spec?.perSession ? MAX_PER_SESSION_AWAITED : MAX_AWAITED_REQUESTS
    if (this.awaited.size >= limit) {
      const oldest = this.awaited.keys().next().value
      if (oldest !== undefined) {
        this.awaited.delete(oldest)
      }
    }
    this.awaited.set(key, {
      id,
      method,
      ...(sessionId ? { sessionId } : {}),
      keep,
      outstanding,
      evict,
      since: this.lastAgentSeq,
      ...(request && line.length <= MAX_KEPT_LINE_CHARS ? { request: line } : {})
    })
  }

  /** An awaited request's answer: the latest success is kept, a listed one noted answered. */
  observeAnswer(
    key: string,
    succeeded: boolean,
    record: ProviderRelayRecord,
    answerSessionId?: string
  ): void {
    const awaited = this.awaited.get(key)
    if (!awaited) {
      return
    }
    this.awaited.delete(key)
    const sid = awaited.sessionId ?? answerSessionId
    if (awaited.evict) {
      if (succeeded && sid) {
        this.evictSession(sid)
      }
      return
    }
    if (awaited.outstanding) {
      const { id, method, since } = awaited
      const answerKey = this.spec?.perSession ? key : method
      if (this.spec?.perSession && this.answered.size >= MAX_PER_SESSION_AWAITED) {
        const oldest = this.answered.keys().next().value
        if (oldest !== undefined) {
          this.answered.delete(oldest)
        }
      }
      this.answered.set(answerKey, {
        id,
        method,
        ...(sid ? { sessionId: sid } : {}),
        seq: record.seq,
        since
      })
    }
    const scopedSid = this.spec?.perSession ? sid : undefined
    const suffix = scopedSid ? `:${scopedSid}` : ''
    // Only a success is state worth restoring; a refused request leaves the last one standing.
    if (awaited.keep && succeeded) {
      this.keepLine(`a:${awaited.method}${suffix}`, record, scopedSid)
    }
    // Kept at its answer's seq, so it orders after the session start it changed; when the answer
    // itself is also kept, negate seq so single-line-per-seq readers never see the request overwrite it.
    if (awaited.request !== undefined && succeeded) {
      this.keepLine(
        `q:${awaited.method}${suffix}`,
        { seq: awaited.keep ? -record.seq : record.seq, line: awaited.request },
        scopedSid
      )
    }
  }

  private keep(marker: string, record: ProviderRelayRecord, sessionId?: string): void {
    this.keepLine(`l:${marker}${sessionId ? `:${sessionId}` : ''}`, record, sessionId)
  }

  private evictSession(sessionId: string): void {
    const names = this.sessionKeys.get(sessionId)
    if (names) {
      for (const name of names) {
        const existing = this.kept.get(name)
        if (existing) {
          this.kept.delete(name)
          this.chars -= existing.line.length
        }
      }
      this.sessionKeys.delete(sessionId)
    }
    for (const [key, entry] of this.answered) {
      if (entry.sessionId === sessionId) {
        this.answered.delete(key)
      }
    }
  }

  private keepLine(name: string, record: ProviderRelayRecord, sessionId?: string): void {
    const previous = this.kept.get(name)
    if (previous) {
      this.kept.delete(name)
      this.chars -= previous.line.length
      if (sessionId) {
        this.sessionKeys.get(sessionId)?.delete(name)
      }
    }
    // A line too large to keep drops the stale one: an older state is worse than none.
    if (
      record.line.length > MAX_KEPT_LINE_CHARS ||
      this.chars + record.line.length > MAX_KEPT_CHARS
    ) {
      return
    }
    this.kept.set(name, record)
    this.chars += record.line.length
    if (sessionId) {
      let names = this.sessionKeys.get(sessionId)
      if (!names) {
        names = new Set()
        this.sessionKeys.set(sessionId, names)
      }
      names.add(name)
    }
  }
}
