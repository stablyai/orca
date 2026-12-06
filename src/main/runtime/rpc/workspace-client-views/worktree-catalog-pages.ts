import { randomBytes } from 'node:crypto'
import type { WorktreePsPageReader } from '../../../../shared/worktree/catalog/worktree-catalog-pages'
import {
  prepareWorktreePageStart,
  serveWorktreePageCursor,
  WORKTREE_PAGE_MAX_INTERVALS,
  WorktreePageError,
  type WorktreePageCursor,
  type WorktreePageEnvelope,
  type WorktreePageReply,
  type WorktreePageTerminalReply
} from './worktree-catalog-page-wire'

const CURSOR_IDLE_MS = 30_000
const CURSOR_LIFETIME_MS = 120_000
const MAX_BUILDS = 2
const MAX_OWNERS = 64
const CATALOG_CHARGE_LIMIT = 64 * 1024 * 1024
const GLOBAL_CHARGE_LIMIT = 128 * 1024 * 1024
const CURSOR_FIXED_CHARGE = 1024 + WORKTREE_PAGE_MAX_INTERVALS * 16
export type WorktreePageOwner = Readonly<{
  deviceId: string
  connectionId: string
  reader: WorktreePsPageReader
}>

type Cursor = WorktreePageCursor & {
  readonly ownerKey: string
  readonly connectionId: string
  readonly deviceId: string
  readonly runtimeId: string
  readonly charge: number
  readonly expiresAt: number
  expiryTimer: ReturnType<typeof setTimeout> | null
}

type Build = {
  readonly owner: WorktreePageOwner
  readonly ownerKey: string
  readonly connectionId: string
  fenced: boolean
  charge: number
}

type PageBase = {
  snapshotId: string
  hashes: readonly string[]
  connectionId: string
  charge: number
  expiryTimer?: ReturnType<typeof setTimeout>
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
  private readonly baseByOwner = new Map<string, PageBase>()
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
      const owners = new Set([...this.baseByOwner.keys(), ...this.buildByOwner.keys()])
      owners.add(ownerKey)
      if (owners.size > MAX_OWNERS) {
        throw new WorktreePageError('page_busy')
      }
    }
    if (previous) {
      previous.fenced = true
    }
    const build: Build = {
      owner,
      ownerKey,
      connectionId: owner.connectionId,
      fenced: false,
      charge: 0
    }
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

  private completeBuild(build: Build, base: PageBase, cursor: boolean, signal?: AbortSignal): void {
    this.assertBuildCurrent(build, signal)
    const previous = this.cursorByOwner.get(build.ownerKey)
    if (previous) {
      this.drop(previous)
    }
    this.dropBase(build.ownerKey)
    if (!cursor) {
      base.expiryTimer = setTimeout(() => this.dropBase(build.ownerKey), CURSOR_IDLE_MS)
      base.expiryTimer.unref?.()
    }
    this.baseByOwner.set(build.ownerKey, base)
    build.charge -= base.charge
  }

  /**
   * Freezes a full catalog for `owner` and returns its first page. The rows are serialized one at
   * a time within the page budget; a row that cannot fit any page refuses the whole read.
   */
  publish(args: {
    build: Build
    requestId: string
    runtimeId: string
    maxBytes: number
    afterSnapshotId: string | null
    envelope: WorktreePageEnvelope
    rows: readonly unknown[]
    signal?: AbortSignal
  }): WorktreePageReply | WorktreePageTerminalReply {
    const { build, maxBytes } = args
    const { owner, ownerKey } = build
    this.assertBuildCurrent(build, args.signal)
    this.chargeBuild(build, CURSOR_FIXED_CHARGE)
    const id = `pc_${randomBytes(32).toString('base64url')}`
    const prepared = prepareWorktreePageStart({
      ...args,
      id,
      previous: this.baseByOwner.get(ownerKey),
      charge: (bytes) => this.chargeBuild(build, bytes),
      assertCurrent: () => this.assertBuildCurrent(build, args.signal)
    })
    const base: PageBase = { ...prepared.base, connectionId: owner.connectionId }
    if (prepared.kind === 'terminal') {
      this.completeBuild(build, base, false, args.signal)
      return prepared.terminal
    }
    const now = this.now()
    const cursor: Cursor = {
      id,
      ownerKey,
      connectionId: owner.connectionId,
      deviceId: owner.deviceId,
      maxBytes,
      rowCap: prepared.rowCap,
      firstPageRowCap: prepared.firstPageRowCap,
      runtimeId: args.runtimeId,
      snapshotId: base.snapshotId,
      envelope: prepared.envelope,
      rows: prepared.rows,
      rowBytes: prepared.rowBytes,
      intervals: new Map(),
      nextOffset: 0,
      charge: CURSOR_FIXED_CHARGE + prepared.retainedCharge,
      expiresAt: now + CURSOR_LIFETIME_MS,
      expiryTimer: null
    }
    const first = serveWorktreePageCursor(cursor, 0, args.requestId, args.runtimeId)
    this.completeBuild(build, base, true, args.signal)
    this.cursors.set(id, cursor)
    this.cursorByOwner.set(ownerKey, id)
    build.charge -= cursor.charge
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
    if (cursor && this.now() >= cursor.expiresAt) {
      this.drop(cursor.id)
      throw new WorktreePageError('page_cursor_expired')
    }
    if (
      !cursor ||
      cursor.deviceId !== args.deviceId ||
      cursor.connectionId !== args.connectionId ||
      cursor.runtimeId !== args.runtimeId
    ) {
      throw new WorktreePageError('page_cursor_expired')
    }
    const replay = cursor.intervals.has(args.offset)
    if (!replay && (args.offset !== cursor.nextOffset || args.offset >= cursor.rows.length)) {
      throw new WorktreePageError('page_cursor_mismatch', { offset: args.offset })
    }
    args.holdReply(this.reserveReply(cursor.maxBytes))
    const reply = serveWorktreePageCursor(cursor, args.offset, args.requestId, args.runtimeId)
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
    for (const [owner, base] of this.baseByOwner) {
      if (base.connectionId === connectionId) {
        this.dropBase(owner)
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
    for (const owner of this.baseByOwner.keys()) {
      this.dropBase(owner)
    }
    this.buildByOwner.clear()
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
      this.dropBase(cursor.ownerKey)
    }
    this.charged -= cursor.charge
  }

  private dropBase(ownerKey: string): void {
    const base = this.baseByOwner.get(ownerKey)
    if (base) {
      clearTimeout(base.expiryTimer)
      this.baseByOwner.delete(ownerKey)
      this.charged -= base.charge
    }
  }
}
