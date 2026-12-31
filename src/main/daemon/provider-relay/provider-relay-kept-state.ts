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
const PER_SESSION_KEPT_BUDGET_CHARS = 1024 * 1024
const MAX_SHARED_SERVER_KEPT_CHARS = 16 * 1024 * 1024
/** Markers name a message kind, which comes before its payload; only a bounded head is scanned. */
const MARKER_SCAN_CHARS = 64 * 1024
/** Client requests awaited for keeping or listing; a client that never gets answers can't grow the map. */
const MAX_AWAITED_REQUESTS = 64
const MAX_PER_SESSION_AWAITED = 256

/** `since`: the last agent line's seq when the request was written. */
type AwaitedRequest = ProviderRelayOutstandingRequest & {
  keep: boolean
  outstanding: boolean
  evict?: boolean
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
  private spec: ProviderRelayKeepSpec | null
  /** What every marker starts with: a line is searched once for it, not once per marker. */
  private markerPrefix: string
  /** Client requests named by the keep spec, by key, until answered. */
  private readonly awaited: Map<string, AwaitedRequest>
  /** Per outstanding-tracked method, the latest one answered and the seq of its answer. */
  private readonly answered: Map<string, AnsweredRequest>
  /** `a:<method>` or `l:<marker>` → the latest line for it. */
  private readonly kept: Map<string, ProviderRelayRecord>
  private readonly sessionKeys: Map<string, Set<string>>
  chars: number
  private lastAgentSeq: number
  /** The attaching app asked for kept lines (its first reattach); any other attach drops them. */
  sendOnAttach: boolean

  constructor() {
    this.spec = null
    this.markerPrefix = ''
    this.awaited = new Map()
    this.answered = new Map()
    this.kept = new Map()
    this.sessionKeys = new Map()
    this.chars = 0
    this.lastAgentSeq = 0
    this.sendOnAttach = false
  }

  configure(spec: unknown): void {
    this.spec = readProviderRelayKeepSpec(spec)
    this.markerPrefix = commonPrefix(this.spec?.lines ?? [])
  }

  /** The quoted methods the spec answers itself; a held line naming none needs no parse. */
  get replyMethods(): string[] {
    const replies = this.spec?.replies
    if (!replies) {
      return []
    }
    const keys = Object.keys(replies)
    const quoted: string[] = []
    for (let i = 0; i < keys.length; i++) {
      quoted.push(JSON.stringify(keys[i]!))
    }
    return quoted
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
    if (!this.sendOnAttach || this.kept.size === 0) {
      return []
    }
    const out: ProviderRelayRecord[] = []
    for (const record of this.kept.values()) {
      out.push(record)
    }
    if (out.length > 1) {
      out.sort((a, b) => a.seq - b.seq)
    }
    return out
  }

  /** The kept lines an attach sends and their names, taken together: a line kept while the attach
   *  awaits would otherwise be named in its reply but never sent as kept. */
  snapshot(): { records: ProviderRelayRecord[]; lines: ProviderRelayKeptLine[] } {
    return { records: this.records(), lines: this.lines() }
  }

  /** Which kept seq answers to which name. */
  lines(): ProviderRelayKeptLine[] {
    if (!this.sendOnAttach || this.kept.size === 0) {
      return []
    }
    const out: ProviderRelayKeptLine[] = []
    for (const [name, record] of this.kept) {
      out.push({ seq: record.seq, name })
    }
    return out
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
    const outstanding: ProviderRelayOutstandingRequest[] = []
    for (const request of this.answered.values()) {
      if (request.seq <= afterSeq) {
        continue
      }
      const item: ProviderRelayOutstandingRequest = {
        id: request.id,
        method: request.method
      }
      if (request.sessionId) {
        item.sessionId = request.sessionId
      }
      item.answered = true
      if (request.since >= afterSeq) {
        item.replayedWhole = true
      }
      outstanding.push(item)
    }
    for (const request of this.awaited.values()) {
      if (!request.outstanding) {
        continue
      }
      const item: ProviderRelayOutstandingRequest = {
        id: request.id,
        method: request.method
      }
      if (request.sessionId) {
        item.sessionId = request.sessionId
      }
      if (request.since >= afterSeq) {
        item.replayedWhole = true
      }
      outstanding.push(item)
    }
    const details: {
      kept?: ProviderRelayKeptLine[]
      outstanding?: ProviderRelayOutstandingRequest[]
      launchNote?: string
    } = {}
    if (kept.length > 0) {
      details.kept = kept
    }
    if (outstanding.length > 0) {
      details.outstanding = outstanding
    }
    if (this.spec?.note !== undefined) {
      details.launchNote = this.spec.note
    }
    return details
  }

  /** Keeps the line under each marker it names. */
  observeAgentLine(record: ProviderRelayRecord): void {
    this.lastAgentSeq = record.seq
    const spec = this.spec
    if (!spec || spec.lines.length === 0) {
      return
    }
    const { line } = record
    const head = line.length > MARKER_SCAN_CHARS ? line.slice(0, MARKER_SCAN_CHARS) : line
    const { lines } = spec
    const prefix = this.markerPrefix
    if (!prefix) {
      for (let i = 0; i < lines.length; i++) {
        const marker = lines[i]!
        if (head.includes(marker)) {
          this.keep(marker, record)
        }
      }
      return
    }
    // Only the first: the update's own kind precedes its payload, which may quote another's.
    const at = head.indexOf(prefix)
    if (at !== -1) {
      for (let i = 0; i < lines.length; i++) {
        const marker = lines[i]!
        if (head.startsWith(marker, at)) {
          this.keep(marker, record)
        }
      }
    }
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
    const evict = this.spec?.perSession === true && method === 'session/close' && Boolean(sessionId)
    if (
      !key ||
      !(keep || outstanding || request || evict) ||
      (typeof id !== 'number' && typeof id !== 'string')
    ) {
      return
    }
    const cap = this.spec?.perSession ? MAX_PER_SESSION_AWAITED : MAX_AWAITED_REQUESTS
    if (this.awaited.size >= cap) {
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
      ...(evict ? { evict: true } : {}),
      since: this.lastAgentSeq,
      ...(request && line.length <= MAX_KEPT_LINE_CHARS ? { request: line } : {})
    })
  }

  /** An awaited request's answer: the latest success is kept, a listed one noted answered. */
  observeAnswer(
    key: string,
    succeeded: boolean,
    record: ProviderRelayRecord,
    answerSid?: string
  ): void {
    const awaited = this.awaited.get(key)
    if (!awaited) {
      return
    }
    this.awaited.delete(key)
    const sid = awaited.sessionId ?? answerSid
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
    const scoped = this.spec?.perSession ? sid : undefined
    const suffix = scoped ? `:${scoped}` : ''
    // Only a success is state worth restoring; a refused request leaves the last one standing.
    if (awaited.keep && succeeded) {
      this.keepLine(`a:${awaited.method}${suffix}`, record, scoped)
    }
    // Kept at its answer's seq, so it orders after the session start it changed; when the answer
    // itself is also kept, negate seq so single-line-per-seq readers never see the request overwrite it.
    if (awaited.request !== undefined && succeeded) {
      this.keepLine(
        `q:${awaited.method}${suffix}`,
        { seq: awaited.keep ? -record.seq : record.seq, line: awaited.request },
        scoped
      )
    }
  }

  private keep(marker: string, record: ProviderRelayRecord): void {
    let sid: string | undefined
    if (this.spec?.perSession) {
      try {
        const p = JSON.parse(record.line)?.params
        if (typeof p?.sessionId === 'string' && p.sessionId.length > 0) {
          sid = p.sessionId
        }
      } catch {
        /* ignore malformed line */
      }
    }
    this.keepLine(`l:${marker}${sid ? `:${sid}` : ''}`, record, sid)
  }

  private evictSession(sid: string): void {
    for (const name of this.sessionKeys.get(sid) ?? []) {
      const prev = this.kept.get(name)
      if (prev) {
        this.kept.delete(name)
        this.chars -= prev.line.length
      }
    }
    this.sessionKeys.delete(sid)
    for (const [k, entry] of this.awaited) {
      if (entry.sessionId === sid) {
        this.awaited.delete(k)
      }
    }
    for (const [k, entry] of this.answered) {
      if (entry.sessionId === sid) {
        this.answered.delete(k)
      }
    }
  }

  private maxKeptChars(sid?: string): number {
    if (!this.spec?.perSession) {
      return MAX_KEPT_CHARS
    }
    const sessions = this.sessionKeys.size + (sid && !this.sessionKeys.has(sid) ? 1 : 0)
    return Math.min(
      MAX_SHARED_SERVER_KEPT_CHARS,
      Math.max(MAX_KEPT_CHARS, sessions * PER_SESSION_KEPT_BUDGET_CHARS)
    )
  }

  private evictReplaceableLinesFor(neededChars: number, budget: number): void {
    for (const [keptName, keptRecord] of this.kept) {
      if (this.chars + neededChars <= budget) {
        return
      }
      if (!keptName.startsWith('l:')) {
        continue
      }
      this.kept.delete(keptName)
      this.chars -= keptRecord.line.length
      for (const [sessionId, keys] of this.sessionKeys) {
        if (keys.delete(keptName) && keys.size === 0) {
          this.sessionKeys.delete(sessionId)
        }
      }
    }
  }

  private keepLine(name: string, record: ProviderRelayRecord, sid?: string): void {
    const previous = this.kept.get(name)
    if (previous) {
      this.kept.delete(name)
      this.chars -= previous.line.length
      if (sid) {
        this.sessionKeys.get(sid)?.delete(name)
      }
    }
    const budget = this.maxKeptChars(sid)
    if (
      record.line.length <= MAX_KEPT_LINE_CHARS &&
      this.chars + record.line.length > budget &&
      !name.startsWith('l:')
    ) {
      this.evictReplaceableLinesFor(record.line.length, budget)
    }
    // A line too large to keep drops the stale one: an older state is worse than none.
    if (record.line.length > MAX_KEPT_LINE_CHARS || this.chars + record.line.length > budget) {
      if (sid && this.sessionKeys.get(sid)?.size === 0) {
        this.sessionKeys.delete(sid)
      }
      return
    }
    this.kept.set(name, record)
    this.chars += record.line.length
    if (sid) {
      const set = this.sessionKeys.get(sid) ?? new Set<string>()
      set.add(name)
      this.sessionKeys.set(sid, set)
    }
  }
}
