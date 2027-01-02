import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { agentSessionAttachmentStoreRoot } from '../../agent-session-attachments/agent-session-attachment-references'
import {
  collectMoveReferences,
  moveBody,
  type MoveReferences,
  type MoveStore
} from './chat-move-paths'
import { MoveQueue, type MovedQueue } from './chat-move-queue'
import type { IncomingAssets } from './chat-move-assets'
import type { MovedItemIds } from '../../../bots/items/bot-moved-items'
import { moveItemIds } from './chat-move-items'
// Runs in the journal's workers only: a row can be tens of megabytes, so main never holds one.
import { closeSync, fstatSync, fsyncSync, openSync, readSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { CHAT_MOVE_LIMIT, type ChatMoveFile } from '#shared/rpc-contract/chat-move/chat-move-params'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-body-admission'
import {
  agentJournalProducerLinkageFields,
  AgentJournalTurnScopeSchema
} from '#shared/agent-session/journal/agent-session-journal-schemas'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_MOVED_AGAIN,
  AGENT_SESSION_MOVED_FROM_LEAD,
  AGENT_SESSION_MOVED_FROM_PRESENTATION
} from '#shared/agent-session/lifecycle/agent-session-moved-to'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { outcomeFormat1EntryParsers } from '../outcomes/journal-outcome-format-1'
import type { JournalForkPreparationResult } from './journal-fork-preparation'

const BLOCK = 64 * 1024

export type MovedChatSource = {
  movedFrom: NonNullable<AgentSessionRecord['movedFrom']>
  localCopy?: true
  file: ChatMoveFile
  path: string
  assets: IncomingAssets
  /** What its bot's items are called here. */
  items?: MovedItemIds
  /** The move of its bot, if it comes with one. */
  botMove?: string
}
export type MovedChatRow = JournalReplacementItem & { submission?: AgentJournalSubmission }
/** Where a stage page takes its rows from. */
export type JournalForkStageRows = {
  moved: boolean
  next(limit: number): MovedChatRow | undefined
  rowBytes(row: MovedChatRow): number
  acceptRow(): void
}
export type ChatMovePlace = {
  offset: number
  rows: number
  movedBefore?: true
  read?: true
  ended: boolean
  queue?: MovedQueue
}

/** One line for the header, one per row, one with the row count; later entries may follow it. */
export class ChatMoveWriter {
  private readonly fd: number
  private byteLength = 0

  private readonly refs: MoveReferences
  private readonly root: string
  constructor(
    private readonly source: {
      path: string
      sessionId: string
      installationId: string
      uploads: readonly string[]
    },
    private readonly queue: MovedQueue,
    private readonly db: Database.Database
  ) {
    this.root = agentSessionAttachmentStoreRoot(dirname(dirname(source.path)))
    this.refs = { uploads: new Set(source.uploads), visuals: new Set() }
    this.fd = openSync(source.path, 'wx', 0o600)
    try {
      this.line({ version: 1, sessionId: source.sessionId, installationId: source.installationId })
    } catch (error) {
      this.close()
      throw error
    }
  }

  write(step: JournalForkPreparationResult): JournalForkPreparationResult {
    if (step.kind === 'page') {
      for (const { identity, ...row } of step.items) {
        collectMoveReferences(this.root, row.body, this.refs)
        this.line({ itemId: agentJournalItemKey(identity), ...row })
      }
      return { kind: 'progress', sourceReleased: true }
    }
    if (step.kind === 'complete') {
      this.line({ rows: step.count })
      this.line(this.queue)
      for (const { card } of this.queue.cards) {
        collectMoveReferences(this.root, card.body, this.refs)
      }
      const claimed = this.db.prepare(
        'SELECT 1 FROM agent_session_attachment_claims WHERE upload_id=? AND session_id=?'
      )
      for (const id of this.refs.uploads) {
        if (!claimed.get(id, this.source.sessionId)) {
          this.refs.uploads.delete(id)
        }
      }
      fsyncSync(this.fd)
      return {
        ...step,
        refs: this.refs,
        file: { byteLength: this.byteLength }
      }
    }
    return step
  }

  close(): void {
    closeSync(this.fd)
  }

  private line(value: unknown): void {
    const bytes = Buffer.from(`${JSON.stringify(value)}\n`)
    this.byteLength += bytes.length
    if (this.byteLength > CHAT_MOVE_LIMIT) {
      throw new Error('chat_move_too_large')
    }
    writeFileSync(this.fd, bytes)
  }
}

/** Reads on from the stage's saved place, which a rolled-back page leaves where it was. */
export class ChatMoveReader implements JournalForkStageRows {
  readonly moved = true
  readonly place: ChatMovePlace
  private lineBytes = 0
  private window = Buffer.alloc(0)
  private readonly here: MoveStore
  private readonly fd: number

  constructor(
    private readonly source: MovedChatSource,
    root: string,
    place?: ChatMovePlace
  ) {
    this.here = { root, windows: process.platform === 'win32' }
    this.fd = openSync(source.path, 'r')
    this.place = place ? { ...place } : { offset: 0, rows: 0, ended: false }
    if (!place) {
      try {
        this.readHeader()
      } catch (error) {
        this.close()
        throw error
      }
    }
  }

  /** The next row, or undefined at the end or when its line is longer than `limit`. */
  next(limit: number): MovedChatRow | undefined {
    if (this.place.ended) {
      return undefined
    }
    if (this.place.read) {
      return this.arrivalRow()
    }
    try {
      const value = this.line(limit)
      if (value === undefined) {
        return undefined
      }
      if (value && typeof value === 'object' && 'itemId' in value) {
        const row = decodeRow(value)
        const { body } = row
        if (body.kind === 'status' && body.presentation === AGENT_SESSION_MOVED_FROM_PRESENTATION) {
          // One "Moved from" per chat: this arrival's own replaces it.
          this.place.movedBefore = true
          this.acceptRow()
          return this.next(limit)
        }
        this.moveBody(row.body)
        return row
      }
      z.strictObject({ rows: z.literal(this.place.rows) }).parse(value)
      this.accept()
      const { rowBytes } = this.source.assets
      const queue = MoveQueue.parse(this.line(CHAT_MOVE_LIMIT))
      this.accept()
      for (const { card } of queue.cards) {
        if (
          card.body.role !== 'user' ||
          card.body.origin !== undefined ||
          card.body.from !== undefined
        ) {
          throw new Error('chat_move_invalid_card')
        }
        this.moveBody(card.body)
      }
      this.place.queue = queue
      if (
        this.place.offset !== rowBytes ||
        fstatSync(this.fd).size !== this.source.file.byteLength
      ) {
        throw new Error('the bytes differ from the sent file')
      }
      if (this.source.localCopy) {
        this.place.ended = true
        return undefined
      }
      this.place.read = true
      return this.arrivalRow()
    } catch (cause) {
      throw new Error('chat_move_invalid_file', { cause })
    }
  }

  rowBytes(): number {
    return this.lineBytes
  }

  acceptRow(): void {
    if (this.place.read) {
      this.place.ended = true
      return
    }
    this.accept()
    this.place.rows++
  }

  close(): void {
    closeSync(this.fd)
  }

  /** Last of all, in no turn: where the rows before it came from. */
  private arrivalRow(): MovedChatRow {
    const text = `${AGENT_SESSION_MOVED_FROM_LEAD} ${this.source.movedFrom.label}`
    return {
      identity: {
        provider: 'orca',
        clientMessageId: this.place.movedBefore
          ? AGENT_SESSION_MOVED_AGAIN
          : AGENT_SESSION_MOVED_FROM_PRESENTATION
      },
      body: { kind: 'status', presentation: AGENT_SESSION_MOVED_FROM_PRESENTATION, text },
      observedAt: Date.now(),
      ownerFence: 0,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  }

  private moveBody(body: MovedChatRow['body']): void {
    const { assets, items } = this.source
    moveBody(body, assets.paths, this.here)
    if (items) {
      moveItemIds(body, items)
    }
  }

  private accept(): void {
    this.place.offset += this.lineBytes
    this.window = this.window.subarray(this.lineBytes)
  }

  private readHeader(): void {
    const { sessionId, installationId } = this.source.movedFrom
    const header = z.strictObject({
      version: z.literal(1),
      sessionId: z.literal(sessionId),
      installationId: z.literal(installationId)
    })
    if (!header.safeParse(this.line(BLOCK)).success) {
      throw new Error('chat_move_invalid_file')
    }
    this.accept()
  }

  private line(limit: number): unknown {
    const left = this.source.assets.rowBytes - this.place.offset
    for (let size = BLOCK; ; size *= 16) {
      const end = this.window.indexOf(10)
      if (end + 1 > limit || (end === -1 && this.window.length > limit)) {
        return undefined
      }
      if (end !== -1) {
        this.lineBytes = end + 1
        return JSON.parse(this.window.toString('utf8', 0, end))
      }
      if (this.window.length >= left) {
        throw new Error('the last line is cut')
      }
      const next = Buffer.allocUnsafe(Math.min(size, left))
      if (readSync(this.fd, next, 0, next.length, this.place.offset) !== next.length) {
        throw new Error('the file is short')
      }
      this.window = next
    }
  }
}

const Row = lazyZodSchema(() =>
  z.strictObject({
    itemId: z.string(),
    body: z.unknown(),
    observedAt: z.number(),
    ownerFence: z.literal(0),
    turnScope: AgentJournalTurnScopeSchema.optional(),
    ...agentJournalProducerLinkageFields(),
    submission: z.unknown().optional()
  })
)
function decodeRow(value: unknown): MovedChatRow {
  const { itemId, submission, ...row } = Row.parse(value)
  const identity = parseAgentJournalItemKey(itemId)
  if (
    !identity ||
    agentJournalItemKey(identity) !== itemId ||
    readAgentJournalItemBody(row.body) !== 'readable' ||
    (row.turnScope?.kind === 'turn' && !row.turnScope.turnItemId)
  ) {
    throw new Error('chat_move_invalid_row')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: row metadata and the open journal body were validated above.
  const item = { ...row, identity } as JournalReplacementItem
  if (submission === undefined) {
    return item
  }
  if (identity.provider !== 'orca' || item.body.kind !== 'message' || item.body.role !== 'user') {
    throw new Error('chat_move_invalid_send')
  }
  const [, send] = outcomeFormat1EntryParsers.submissions.parse([
    identity.clientMessageId,
    submission
  ])
  if (
    send.clientMessageId !== identity.clientMessageId ||
    (send.dispatchState !== 'rejected' && send.dispatchState !== 'unknown')
  ) {
    throw new Error('chat_move_invalid_send')
  }
  return { ...item, submission: send }
}
