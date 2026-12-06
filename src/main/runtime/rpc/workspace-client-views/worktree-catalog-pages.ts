import { randomBytes } from 'node:crypto'
import type { WorktreePsPageReader } from '../../../../shared/worktree/catalog/worktree-catalog-pages'
import {
  fitsWorktreePage,
  freezeWorktreePageEnvelope,
  packWorktreePageRows,
  serializeWorktreePageRow,
  worktreePageReply,
  worktreePageReserve,
  WorktreePageError,
  type WorktreePageEnvelope,
  type WorktreePageReply
} from './worktree-catalog-page-wire'

const CURSOR_IDLE_MS = 30_000
const CURSOR_LIFETIME_MS = 120_000
const MAX_INTERVALS = 1024
const MAX_BUILDS = 2
const MAX_OWNERS = 64
const CATALOG_CHARGE_LIMIT = 64 * 1024 * 1024
const GLOBAL_CHARGE_LIMIT = 128 * 1024 * 1024
const CURSOR_FIXED_CHARGE = 1024 + MAX_INTERVALS * 16
export type WorktreePageOwner = Readonly<{
  deviceId: string
  connectionId: string
  reader: WorktreePsPageReader
}>

type Cursor = {
  readonly id: string
  readonly ownerKey: string
  readonly connectionId: string
  readonly deviceId: string
  readonly maxBytes: number
  readonly rowCap: number
  readonly firstPageRowCap: number
  readonly runtimeId: string
  readonly snapshotId: string
  readonly envelope: WorktreePageEnvelope
  readonly rows: readonly string[]
  readonly rowBytes: Uint32Array
  readonly intervals: Map<number, number>
  nextOffset: number
  readonly charge: number
  readonly expiresAt: number
  expiryTimer: ReturnType<typeof setTimeout> | null
}

type Build = {
  readonly ownerKey: string
  readonly connectionId: string
  fenced: boolean
  charge: number
}

function ownerKeyOf(owner: WorktreePageOwner): string {
  return JSON.stringify([owner.deviceId, owner.connectionId, owner.reader])
}

/**
 * The cursors one server instance holds for paired phones: each a frozen, immutable snapshot of
 * serialized rows, served in byte-bounded intervals that any admitted request id can replay.
 */
export class WorktreeCatalogPageStore {
  private readonly cursors = new Map<string, Cursor>()
  private readonly cursorByOwner = new Map<string, string>()
  private readonly buildByOwner = new Map<string, Build>()
  private readonly builds = new Set<Build>()
  private charged = 0
  private disposed = false

  constructor(private readonly now: () => number = Date.now) {}

  /** Covers bounded encoding/packing scratch and stays held through the dispatch send. */
  reserveReply(maxBytes: number): () => void {
    const charge = maxBytes * 4
    this.charge(charge)
    return () => {
      this.charged -= charge
    }
  }

  /** Reserves a build before any scan; a newer start by the same owner fences older builds. */
  beginBuild(owner: WorktreePageOwner): Build {
    if (this.disposed) {
      throw new WorktreePageError('page_owner_required')
    }
    if (this.builds.size >= MAX_BUILDS) {
      throw new WorktreePageError('page_busy')
    }
    const ownerKey = ownerKeyOf(owner)
    const previous = this.buildByOwner.get(ownerKey)
    if (!previous && !this.cursorByOwner.has(ownerKey)) {
      const owners = new Set([...this.cursorByOwner.keys(), ...this.buildByOwner.keys()])
      if (owners.size >= MAX_OWNERS) {
        throw new WorktreePageError('page_busy')
      }
    }
    if (previous) {
      previous.fenced = true
    }
    const build: Build = { ownerKey, connectionId: owner.connectionId, fenced: false, charge: 0 }
    this.builds.add(build)
    this.buildByOwner.set(ownerKey, build)
    return build
  }

  endBuild(build: Build): void {
    if (this.builds.delete(build)) {
      this.charged -= build.charge
    }
    if (this.buildByOwner.get(build.ownerKey) === build) {
      this.buildByOwner.delete(build.ownerKey)
    }
  }

  completeBuild(build: Build, signal?: AbortSignal): void {
    this.assertBuildCurrent(build, signal)
    const previous = this.cursorByOwner.get(build.ownerKey)
    if (previous) {
      this.drop(previous)
    }
  }

  /**
   * Freezes a full catalog for `owner` and returns its first page. The rows are serialized one at
   * a time within the page budget; a row that cannot fit any page refuses the whole read.
   */
  publish(args: {
    build: Build
    owner: WorktreePageOwner
    requestId: string
    runtimeId: string
    maxBytes: number
    snapshotId: string
    envelope: WorktreePageEnvelope
    rows: readonly unknown[]
    signal?: AbortSignal
  }): WorktreePageReply {
    const { build, owner, maxBytes, snapshotId, envelope } = args
    const ownerKey = ownerKeyOf(owner)
    this.assertBuildCurrent(build, args.signal)
    const total = args.rows.length
    const id = `pc_${randomBytes(32).toString('base64url')}`
    const pageHead = worktreePageReply({ id, snapshotId, maxBytes }, total, total, [])
    // Reserve the extra byte for `done: false` on non-final pages.
    const rowCap = maxBytes - worktreePageReserve(args.runtimeId, pageHead) - 1
    const frozen = freezeWorktreePageEnvelope(envelope, maxBytes, rowCap)
    const firstPageRowCap =
      maxBytes - worktreePageReserve(args.runtimeId, { ...frozen.value, ...pageHead }) - 1
    if (firstPageRowCap < 0) {
      throw new WorktreePageError('page_envelope_too_large', { maxBytes })
    }
    this.chargeBuild(build, CURSOR_FIXED_CHARGE + frozen.charge + total * 12)
    const rows: string[] = []
    const rowBytes = new Uint32Array(total)
    for (let index = 0; index < total; index += 1) {
      this.assertBuildCurrent(build, args.signal)
      const { serialized, byteLength } = serializeWorktreePageRow(
        args.rows[index],
        index,
        rowCap,
        maxBytes
      )
      this.chargeBuild(build, serialized.length * 2)
      rows.push(serialized)
      rowBytes[index] = byteLength
    }
    this.assertBuildCurrent(build, args.signal)
    const now = this.now()
    const cursor: Cursor = {
      id,
      ownerKey,
      connectionId: owner.connectionId,
      deviceId: owner.deviceId,
      maxBytes,
      rowCap,
      firstPageRowCap,
      runtimeId: args.runtimeId,
      snapshotId,
      envelope: frozen.value,
      rows,
      rowBytes,
      intervals: new Map(),
      nextOffset: 0,
      charge: build.charge,
      expiresAt: now + CURSOR_LIFETIME_MS,
      expiryTimer: null
    }
    const first = this.serve(cursor, 0, args.requestId, args.runtimeId)
    this.completeBuild(build, args.signal)
    this.cursors.set(id, cursor)
    this.cursorByOwner.set(ownerKey, id)
    build.charge = 0
    this.touch(cursor)
    return first
  }

  /** Serves the page at `offset` of a cursor this device and connection hold. */
  continue(args: {
    deviceId: string
    connectionId: string
    cursor: string
    offset: number
    requestId: string
    runtimeId: string
    holdReply: (release: () => void) => void
  }): WorktreePageReply {
    const cursor = this.cursors.get(args.cursor)
    if (
      !cursor ||
      cursor.deviceId !== args.deviceId ||
      cursor.connectionId !== args.connectionId ||
      cursor.runtimeId !== args.runtimeId ||
      this.now() >= cursor.expiresAt
    ) {
      throw new WorktreePageError('page_cursor_expired')
    }
    const replay = cursor.intervals.has(args.offset)
    if (!replay && (args.offset !== cursor.nextOffset || args.offset >= cursor.rows.length)) {
      throw new WorktreePageError('page_cursor_mismatch', { offset: args.offset })
    }
    args.holdReply(this.reserveReply(cursor.maxBytes))
    const reply = this.serve(cursor, args.offset, args.requestId, args.runtimeId)
    this.touch(cursor)
    return reply
  }

  /** Frees every cursor and fences every build of a closed connection. */
  releaseConnection(connectionId: string): void {
    for (const cursor of this.cursors.values()) {
      if (cursor.connectionId === connectionId) {
        this.drop(cursor.id)
      }
    }
    for (const build of this.builds) {
      if (build.connectionId === connectionId) {
        build.fenced = true
      }
    }
  }

  dispose(): void {
    this.disposed = true
    for (const build of this.builds) {
      build.fenced = true
    }
    for (const id of this.cursors.keys()) {
      this.drop(id)
    }
    this.buildByOwner.clear()
  }

  private serve(
    cursor: Cursor,
    start: number,
    requestId: string,
    runtimeId: string
  ): WorktreePageReply {
    const total = cursor.rows.length
    const known = cursor.intervals.get(start)
    if (known === undefined && cursor.intervals.size >= MAX_INTERVALS) {
      throw new WorktreePageError('page_limit_capacity', { total })
    }
    const rowCap = start === 0 ? cursor.firstPageRowCap : cursor.rowCap
    const end = known ?? packWorktreePageRows(cursor.rowBytes, start, rowCap, cursor.maxBytes)
    const reply = worktreePageReply(
      cursor,
      total,
      end,
      cursor.rows.slice(start, end).map((row) => JSON.parse(row)),
      start === 0 ? cursor.envelope : undefined
    )
    // The packing reserve covers the widest id; this checks the bytes actually sent.
    if (!fitsWorktreePage(requestId, runtimeId, reply, cursor.maxBytes)) {
      throw new WorktreePageError('page_bound_internal')
    }
    if (known === undefined) {
      cursor.intervals.set(start, end)
      cursor.nextOffset = end
    }
    return reply
  }

  assertBuildCurrent(build: Build, signal?: AbortSignal): void {
    if (
      this.disposed ||
      signal?.aborted ||
      build.fenced ||
      this.buildByOwner.get(build.ownerKey) !== build
    ) {
      throw new WorktreePageError('page_busy')
    }
  }

  private charge(bytes: number): void {
    if (this.charged + bytes > GLOBAL_CHARGE_LIMIT) {
      throw new WorktreePageError('page_busy')
    }
    this.charged += bytes
  }

  private chargeBuild(build: Build, bytes: number): void {
    if (build.charge + bytes > CATALOG_CHARGE_LIMIT) {
      throw new WorktreePageError('page_catalog_too_large')
    }
    this.charge(bytes)
    build.charge += bytes
  }

  private touch(cursor: Cursor): void {
    clearTimeout(cursor.expiryTimer ?? undefined)
    const delay = Math.min(CURSOR_IDLE_MS, cursor.expiresAt - this.now())
    cursor.expiryTimer = setTimeout(() => this.drop(cursor.id), delay)
    cursor.expiryTimer.unref?.()
  }

  private drop(id: string): void {
    const cursor = this.cursors.get(id)
    if (!cursor) {
      return
    }
    clearTimeout(cursor.expiryTimer ?? undefined)
    this.cursors.delete(id)
    if (this.cursorByOwner.get(cursor.ownerKey) === id) {
      this.cursorByOwner.delete(cursor.ownerKey)
    }
    this.charged -= cursor.charge
  }
}
