// The edge host census, one page per admin call, before /v1/assign moves to the edge-native
// director (POST /v1/admin/edge-host-census and /v1/admin/edge-host-index-backfill, app.ts).
// For every relay_assignments row on the edge it asks the host's object (the edge's read-only
// inspect, or verify on an edge without it) whether it holds the row at the same epoch, and the
// user's erasure index (read-only list-hosts) whether it lists the host. The backfill mode adds a
// host the index does not list (index-host), and never inspects.
// Identities never leave this module: the answer is counts, and a cursor sealed with a key derived
// from the director's edge admin key (AES-256-GCM), so a summary that keeps it to resume a run
// names no user and no host.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { EdgeAdmin, EdgeHostIndexAdmin } from './edge-admin-client.js'
import { EdgeAdminUnavailableError } from './edge-admin-client.js'

export type EdgeCensusRow = { userId: string; relayHostId: string; assignmentEpoch: number }
export type EdgeCensusKey = { userId: string; relayHostId: string }
export type EdgeCensusRows = (
  after: EdgeCensusKey | undefined,
  limit: number
) => Promise<{ rows: EdgeCensusRow[]; next?: EdgeCensusKey }>

export type EdgeCensusMode = 'census' | 'backfill-index'
// inspect: the edge's census read (epoch and user). verify: an edge without it; a phone credential
// check with a hash no credential has answers only whether the object holds the host here.
export type EdgeCensusObjectCheck = 'inspect' | 'verify'

export const EDGE_CENSUS_PAGE_MAX = 50
export const EDGE_CENSUS_RATE_MAX = 20
// One page stops taking new rows past this. A row already started still finishes (at most two
// edge calls of up to 3 s each), so a page answers well inside the director's 30 s request
// timeout.
export const EDGE_CENSUS_PAGE_BUDGET_MS = 12_000
// No credential hashes to this (43 base64url characters, all zero bits).
const NO_CREDENTIAL_HASH = 'A'.repeat(43)
const CURSOR_INFO = 'orca-relay-edge-host-census-cursor/v1'

// Exclusive per row. match: the object holds this row (same user, on the edge, not frozen, same
// epoch). Under verify, present: held here (user and epoch unchecked); not_here: missing, moved,
// or frozen.
export type ObjectRowOutcome =
  | 'match'
  | 'missing'
  | 'other_cell'
  | 'other_user'
  | 'frozen'
  | 'epoch_behind'
  | 'epoch_ahead'
  | 'present'
  | 'not_here'
  | 'error'
export type IndexOutcome = 'indexed' | 'not_indexed' | 'no_index' | 'error' | 'indexed_now'

export type EdgeCensusPage = {
  rows: number
  objectRow: Partial<Record<ObjectRowOutcome, number>>
  index: Partial<Record<IndexOutcome, number>>
  edgeCalls: number
  // Distinct reasons from a closed alphabet (EdgeAdminUnavailableError), never an identity.
  errorReasons: Record<string, number>
  cursor: string | null
}

export class EdgeCensusInspectUnavailableError extends Error {
  constructor() {
    super('edge_inspect_unavailable')
  }
}

const CursorSchema = z.tuple([z.string().min(1).max(256), z.string().regex(/^[A-Za-z0-9_-]{16}$/)])

function cursorKey(adminSigningKey: Uint8Array): Buffer {
  return Buffer.from(hkdfSync('sha256', adminSigningKey, Buffer.alloc(0), CURSOR_INFO, 32))
}

export function sealCensusCursor(adminSigningKey: Uint8Array, after: EdgeCensusKey): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', cursorKey(adminSigningKey), iv)
  const sealed = Buffer.concat([cipher.update(JSON.stringify([after.userId, after.relayHostId]), 'utf8'), cipher.final()])
  return Buffer.concat([iv, sealed, cipher.getAuthTag()]).toString('base64url')
}

// Null for anything this director (with this key) did not seal.
export function openCensusCursor(adminSigningKey: Uint8Array, cursor: string): EdgeCensusKey | null {
  try {
    const raw = Buffer.from(cursor, 'base64url')
    if (raw.length < 12 + 16 + 1) return null
    const decipher = createDecipheriv('aes-256-gcm', cursorKey(adminSigningKey), raw.subarray(0, 12))
    decipher.setAuthTag(raw.subarray(raw.length - 16))
    const plain = Buffer.concat([decipher.update(raw.subarray(12, raw.length - 16)), decipher.final()]).toString('utf8')
    const parsed = CursorSchema.safeParse(JSON.parse(plain))
    return parsed.success ? { userId: parsed.data[0], relayHostId: parsed.data[1] } : null
  } catch {
    return null
  }
}

export function classifyInspect(
  row: EdgeCensusRow,
  answer: Awaited<ReturnType<EdgeHostIndexAdmin['inspect']>>
): ObjectRowOutcome {
  if (answer.outcome === 'none') return 'missing'
  if (!answer.onThisCell) return 'other_cell'
  if (!answer.sameUser) return 'other_user'
  if (answer.frozen) return 'frozen'
  if (answer.assignmentEpoch < row.assignmentEpoch) return 'epoch_behind'
  if (answer.assignmentEpoch > row.assignmentEpoch) return 'epoch_ahead'
  return 'match'
}

const reasonOf = (error: unknown): string => {
  if (error instanceof EdgeAdminUnavailableError) {
    const reason = error.message.slice('relay_edge_admin_unavailable:'.length)
    return /^[a-z0-9_]{1,40}$/.test(reason) ? reason : 'other'
  }
  return 'other'
}

export type EdgeHostCensusDependencies = {
  admin: Pick<EdgeAdmin, 'verify'> & EdgeHostIndexAdmin
  rows: EdgeCensusRows
  adminSigningKey: Uint8Array
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export class EdgeHostCensus {
  constructor(private readonly deps: EdgeHostCensusDependencies) {}

  // Strictly one edge call at a time, at most `ratePerSecond`, until the page's rows or its budget
  // run out. The cursor resumes after the last row answered (null: the table's end).
  async page(input: {
    mode: EdgeCensusMode
    objectCheck: EdgeCensusObjectCheck
    cursor?: string
    limit: number
    ratePerSecond: number
    budgetMs?: number
  }): Promise<EdgeCensusPage> {
    const now = this.deps.now ?? Date.now
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
    const after = input.cursor === undefined ? undefined : openCensusCursor(this.deps.adminSigningKey, input.cursor)
    if (after === null) throw new Error('edge_census_cursor_invalid')
    const startedAt = now()
    const budgetMs = input.budgetMs ?? EDGE_CENSUS_PAGE_BUDGET_MS
    const gapMs = Math.ceil(1_000 / Math.min(Math.max(input.ratePerSecond, 1), EDGE_CENSUS_RATE_MAX))
    const result: EdgeCensusPage = { rows: 0, objectRow: {}, index: {}, edgeCalls: 0, errorReasons: {}, cursor: null }
    const count = <K extends string>(bucket: Partial<Record<K, number>>, key: K) => {
      bucket[key] = (bucket[key] ?? 0) + 1
    }
    let lastCallAt = Number.NEGATIVE_INFINITY
    const paced = async <T>(call: () => Promise<T>): Promise<T> => {
      const wait = lastCallAt + gapMs - now()
      if (wait > 0) await sleep(wait)
      lastCallAt = now()
      result.edgeCalls += 1
      return await call()
    }
    // One list per user per page: a user's hosts sort together.
    const listed = new Map<string, Set<string> | null>()
    const listOf = async (userId: string): Promise<Set<string> | null> => {
      if (!listed.has(userId)) {
        const ids = await paced(() => this.deps.admin.listHosts(userId))
        listed.set(userId, ids === null ? null : new Set(ids))
      }
      return listed.get(userId)!
    }

    const page = await this.deps.rows(after, input.limit)
    let last: EdgeCensusKey | undefined
    for (const row of page.rows) {
      // Rows not reached resume on the next call.
      if (result.rows > 0 && now() - startedAt >= budgetMs) break
      if (input.mode === 'census') {
        try {
          if (input.objectCheck === 'inspect') {
            const answer = await paced(() => this.deps.admin.inspect({ relayHostId: row.relayHostId, userId: row.userId }))
            count(result.objectRow, classifyInspect(row, answer))
          } else {
            const verify = this.deps.admin.verify
            if (!verify) throw new EdgeAdminUnavailableError('verify_unsupported')
            const answer = await paced(() =>
              verify({ relayHostId: row.relayHostId, kind: 'resume', tokenHash: NO_CREDENTIAL_HASH })
            )
            count(result.objectRow, answer.outcome === 'not_here' ? 'not_here' : 'present')
          }
        } catch (error) {
          // An edge from before inspect: the whole census must say so, not count it per row.
          if (input.objectCheck === 'inspect' && reasonOf(error) === 'status_404') {
            throw new EdgeCensusInspectUnavailableError()
          }
          count(result.objectRow, 'error')
          count(result.errorReasons, `inspect_${reasonOf(error)}`)
        }
      }
      try {
        const hosts = await listOf(row.userId)
        if (hosts === null) count(result.index, 'no_index')
        else if (hosts.has(row.relayHostId)) count(result.index, 'indexed')
        else if (input.mode === 'census') count(result.index, 'not_indexed')
        else {
          const added = await paced(() => this.deps.admin.indexHost(row.userId, row.relayHostId))
          if (added === null) count(result.index, 'no_index')
          else {
            hosts.add(row.relayHostId)
            count(result.index, 'indexed_now')
          }
        }
      } catch (error) {
        count(result.index, 'error')
        count(result.errorReasons, `index_${reasonOf(error)}`)
      }
      result.rows += 1
      last = { userId: row.userId, relayHostId: row.relayHostId }
    }
    const resumeAfter = result.rows < page.rows.length ? last : page.next
    result.cursor = resumeAfter ? sealCensusCursor(this.deps.adminSigningKey, resumeAfter) : null
    return result
  }
}
