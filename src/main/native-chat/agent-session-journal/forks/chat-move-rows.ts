// Runs in the journal's workers only: a row can be tens of megabytes, so main never holds one.
import { createHash, type Hash } from 'node:crypto'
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
  AgentJournalProducerLinkageFields,
  AgentJournalTurnScopeSchema
} from '#shared/agent-session/journal/agent-session-journal-schemas'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import {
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
  digest: Hash
  rows: number
  read?: true
  ended: boolean
}

/** One line for the header, one per row, one with the row count; later entries may follow it. */
export class ChatMoveWriter {
  private readonly fd: number
  private readonly digest = createHash('sha256')
  private byteLength = 0

  constructor(source: { path: string; sessionId: string; installationId: string }) {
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
        this.line({ itemId: agentJournalItemKey(identity), ...row })
      }
      return { kind: 'progress', sourceReleased: true }
    }
    if (step.kind === 'complete') {
      this.line({ rows: step.count })
      fsyncSync(this.fd)
      return { ...step, file: { byteLength: this.byteLength, sha256: this.digest.digest('hex') } }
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
    this.digest.update(bytes)
    writeFileSync(this.fd, bytes)
  }
}

/** Reads on from the stage's saved place, which a rolled-back page leaves where it was. */
export class ChatMoveReader implements JournalForkStageRows {
  readonly moved = true
  readonly place: ChatMovePlace
  private lineBytes = 0
  private window = Buffer.alloc(0)
  private readonly fd: number

  constructor(
    private readonly source: MovedChatSource,
    place?: ChatMovePlace
  ) {
    this.fd = openSync(source.path, 'r')
    this.place = place
      ? { ...place, digest: place.digest.copy() }
      : { offset: 0, digest: createHash('sha256'), rows: 0, ended: false }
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
        return decodeRow(value)
      }
      z.strictObject({ rows: z.literal(this.place.rows) }).parse(value)
      this.accept()
      const { file } = this.source
      if (
        this.place.offset !== file.byteLength ||
        fstatSync(this.fd).size !== file.byteLength ||
        this.place.digest.copy().digest('hex') !== file.sha256
      ) {
        throw new Error('the bytes differ from the sent file')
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
      identity: { provider: 'orca', clientMessageId: AGENT_SESSION_MOVED_FROM_PRESENTATION },
      body: { kind: 'status', presentation: AGENT_SESSION_MOVED_FROM_PRESENTATION, text },
      observedAt: Date.now(),
      ownerFence: 0,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  }

  private accept(): void {
    this.place.digest.update(this.window.subarray(0, this.lineBytes))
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
    const left = this.source.file.byteLength - this.place.offset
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
    ...AgentJournalProducerLinkageFields,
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
