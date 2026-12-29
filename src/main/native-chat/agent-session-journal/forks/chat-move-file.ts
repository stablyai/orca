import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { readTranscriptLines } from '../../transcript-streaming/transcript-stream-lines'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { z } from 'zod'
import {
  CHAT_MOVE_CHUNK,
  CHAT_MOVE_LIMIT,
  ChatMoveFile
} from '#shared/rpc-contract/chat-move-params'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { readAgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-body-admission'
import {
  AgentJournalProducerLinkageFields,
  AgentJournalTurnScopeSchema
} from '#shared/agent-session/journal/agent-session-journal-schemas'
import type { AgentJournalSubmission } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { stagedChunkIsRetry } from '../../../persistence/migrating-orcad-catalog/blob-transfer/orcad-migration-staged-file'
import type { JournalSqlDatabase } from '../database/journal-sql-database'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'
import { outcomeFormat1EntryParsers } from '../outcomes/journal-outcome-format-1'
import { JournalSqlForkCopy } from './journal-sql-fork-copy'
import type { JournalForkPreparationResult } from './journal-fork-preparation'

type Origin = NonNullable<AgentSessionRecord['movedFrom']>
const directory = (root: string) => join(root, 'chat-moves')
function pathFor(root: string, file: ChatMoveFile, side: 'in' | 'out') {
  return join(directory(root), `${side}-${ChatMoveFile.parse(file).id}`)
}

export async function packChat(
  database: JournalSqlDatabase,
  sessionId: string,
  installationId: string
) {
  const id = randomUUID()
  const folder = directory(database.stateDirectory)
  await mkdir(folder, { recursive: true, mode: 0o700 })
  const path = join(folder, `out-${id}`)
  const output = await open(path, 'wx', 0o600)
  const digest = createHash('sha256')
  let byteLength = 0
  async function write(value: unknown) {
    const bytes = Buffer.from(`${JSON.stringify(value)}\n`)
    byteLength += bytes.length
    if (byteLength > CHAT_MOVE_LIMIT) {
      throw new Error('chat_move_too_large')
    }
    digest.update(bytes)
    await output.writeFile(bytes)
  }
  try {
    const copy = await database.prepareForkCopy({ source: { sessionId, capability: 'move' } })
    try {
      await write({ version: 1, sessionId, installationId })
      for (;;) {
        const step = await copy.next()
        if (step.kind === 'page') {
          await write(
            step.items.map(({ identity, ...rest }) => ({
              itemId: agentJournalItemKey(identity),
              ...rest
            }))
          )
        } else if (step.kind === 'complete') {
          await write({ rows: step.count })
          await output.sync()
          await output.close()
          return {
            file: { id, byteLength, sha256: digest.digest('hex') },
            installationId,
            ...copy.position!
          }
        }
      }
    } finally {
      await copy.close()
    }
  } catch (error) {
    await output.close()
    await rm(path, { force: true })
    throw error
  }
}

export async function readChatChunk(root: string, file: ChatMoveFile, offset: number) {
  const input = await open(pathFor(root, file, 'out'), 'r')
  try {
    const bytes = Buffer.alloc(Math.min(CHAT_MOVE_CHUNK, file.byteLength - offset))
    if (
      !bytes.length ||
      (await input.read(bytes, 0, bytes.length, offset)).bytesRead !== bytes.length
    ) {
      throw new Error('chat_move_short')
    }
    return { data: bytes.toString('base64') }
  } finally {
    await input.close()
  }
}

async function* checkedBytes(path: string, file: ChatMoveFile) {
  const digest = createHash('sha256')
  let size = 0
  for await (const bytes of createReadStream(path, { end: file.byteLength })) {
    size += bytes.length
    digest.update(bytes)
    yield bytes
  }
  if (size !== file.byteLength || digest.digest('hex') !== file.sha256) {
    throw new Error('chat_move_damaged')
  }
}
const writing = new Set<string>()
export async function stageChatChunk(
  root: string,
  file: ChatMoveFile,
  offset: number,
  data: string
) {
  await mkdir(directory(root), { recursive: true, mode: 0o700 })
  const path = pathFor(root, file, 'in')
  if (writing.has(path)) {
    throw new Error('chat_move_busy')
  }
  const bytes = Buffer.from(data, 'base64')
  writing.add(path)
  try {
    const output = await open(path, 'a+', 0o600)
    try {
      const { size } = await output.stat()
      const retry = stagedChunkIsRetry(
        { channel: 'chat', path, offset, bytes, byteLength: file.byteLength },
        size
      )
      if (retry) {
        const existing = Buffer.alloc(bytes.length)
        const { bytesRead } = await output.read(existing, 0, bytes.length, offset)
        if (bytesRead !== bytes.length || !existing.equals(bytes)) {
          throw new Error('chat_move_retry_mismatch')
        }
      } else {
        await output.writeFile(bytes)
        await output.sync()
      }
      const staged = retry ? size : size + bytes.length
      if (staged === file.byteLength) {
        for await (const _ of checkedBytes(path, file)) {
          /* Verify before acknowledging the last chunk. */
        }
      }
      return { size: staged }
    } finally {
      await output.close()
    }
  } finally {
    writing.delete(path)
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
function decodeRow(
  value: unknown
): JournalReplacementItem & { submission?: AgentJournalSubmission } {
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

// A rows terminator leaves room for attachment entries before EOF.
async function* readPages(
  path: string,
  file: ChatMoveFile,
  origin: Origin
): AsyncGenerator<JournalForkPreparationResult> {
  let header = false
  let ended = false
  let count = 0
  let lastItemId: string | null = null
  try {
    for await (const line of readTranscriptLines(checkedBytes(path, file))) {
      const value = JSON.parse(line)
      if (!header) {
        z.strictObject({
          version: z.literal(1),
          sessionId: z.literal(origin.sessionId),
          installationId: z.literal(origin.installationId)
        }).parse(value)
        header = true
      } else if (ended) {
        throw new Error('chat_move_trailing')
      } else if (Array.isArray(value)) {
        if (value.length === 0 || value.length > 64) {
          throw new Error('chat_move_invalid_page')
        }
        const items = value.map(decodeRow)
        yield { kind: 'page', items, ordinal: count, bytes: Buffer.byteLength(line) }
        count += items.length
        lastItemId = agentJournalItemKey(items.at(-1)!.identity)
      } else {
        z.strictObject({ rows: z.literal(count) }).parse(value)
        ended = true
      }
    }
    if (!ended) {
      throw new Error('chat_move_damaged')
    }
    yield { kind: 'complete', count, lastItemId }
  } catch {
    throw new Error('chat_move_invalid_file')
  }
}

export function prepareMovedChat(
  database: JournalSqlDatabase,
  file: ChatMoveFile,
  movedFrom: Origin
) {
  const pages = readPages(pathFor(database.stateDirectory, file, 'in'), file, movedFrom)
  return JournalSqlForkCopy.fromFile({ movedFrom }, pages, () => database.requestSweep())
}
