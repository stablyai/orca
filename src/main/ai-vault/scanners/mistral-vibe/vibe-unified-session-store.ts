import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { aiVaultScanIssueText } from '../../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { extractString } from '../../../../shared/text/trimmed-string'
import {
  openTranscriptReadStream,
  wslGatedReadFile
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { parseJsonObject } from '../../parsing/session-json-object'
import { arrayValue, asRecord } from '../../parsing/session-record-fields'
import { AiVaultScanIssueError } from '../../parsing/session-scan-issues'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'

type JsonRecord = Record<string, unknown>

const STORE_FORMAT = 'mistral.vibe.unified-session-store/v1'
// 11 adds gzip chunks; Vibe raises the minor again only for changes older readers must not attempt.
const READABLE_STORE_FORMAT_MINOR = 11
const MAX_INFLATED_CHUNK_BYTES = 64 * 1024 * 1024
const inflate = promisify(gunzip)

const unreadable = () =>
  new AiVaultScanIssueError(aiVaultScanIssueText('sessionMetadataUnreadable'))

async function readStoreFile(
  path: string,
  encoding: BufferEncoding,
  signal?: AbortSignal
): Promise<string> {
  // Deferred so an already-aborted signal reports as the shared cancelled error.
  return waitForAiVaultScan(
    Promise.resolve().then(() => wslGatedReadFile(path, encoding, 'scan', signal)),
    signal
  )
}

async function readStoreRecord(path: string, signal?: AbortSignal): Promise<JsonRecord> {
  const record = parseJsonObject(await readStoreFile(path, 'utf-8', signal))
  if (!record) {
    throw unreadable()
  }
  return record
}

async function readChunk(sessionDir: string, digest: string, signal?: AbortSignal) {
  const path = join(sessionDir, 'chunks', `${digest}.json`)
  let content: string
  try {
    content = await readStoreFile(path, 'utf-8', signal)
  } catch (error) {
    if (!isMissingTranscriptPathError(error)) {
      throw error
    }
    const compressed = Buffer.from(await readStoreFile(`${path}.gz`, 'base64', signal), 'base64')
    content = (await inflate(compressed, { maxOutputLength: MAX_INFLATED_CHUNK_BYTES })).toString()
  }
  return entryRecords(JSON.parse(content))
}

const entryRecords = (value: unknown): JsonRecord[] =>
  arrayValue(value).flatMap((entry) => {
    const record = asRecord(entry)
    return record ? [record] : []
  })

/** What the session recorded after its current generation's snapshot. */
async function readJournalOps(path: string, signal?: AbortSignal): Promise<JsonRecord[]> {
  const ops: JsonRecord[] = []
  const input = openTranscriptReadStream(path, { encoding: 'utf-8' }, 'scan', signal)
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      // A torn last line parses to null.
      const record = line.includes('"projection_delta"') ? parseJsonObject(line) : null
      if (record?.type === 'projection_delta') {
        ops.push(...entryRecords(asRecord(record.payload)?.delta))
      }
    }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (!isMissingTranscriptPathError(error)) {
      throw error
    }
  } finally {
    lines.close()
    input.destroy()
  }
  return ops
}

function replayEntryOps(entries: JsonRecord[], ops: readonly JsonRecord[]): JsonRecord[] {
  let replayed = entries
  for (const op of ops) {
    const entry = asRecord(op.entry)
    if (op.op === 'append_entry' && entry) {
      replayed.push(entry)
    } else if (op.op === 'replace_entry' && entry) {
      replayed = replayed.map((existing) => (existing.id === op.id ? entry : existing))
    } else if (op.op === 'remove_entry') {
      replayed = replayed.filter((existing) => existing.id !== op.id)
    } else if (op.op === 'set_history_entries') {
      replayed = entryRecords(op.entries)
    }
  }
  return replayed
}

/** A unified session's whole history: CURRENT names a generation, whose manifest lists the history
 *  chunks in order and the journal that continues them. */
export async function openVibeUnifiedHistory(
  sessionDir: string,
  signal?: AbortSignal
): Promise<{ totalTokens: number | null; entries: AsyncGenerator<JsonRecord> }> {
  const current = await readStoreRecord(join(sessionDir, 'CURRENT'), signal)
  const generation = extractString(current.generation)
  if (
    current.store_format !== STORE_FORMAT ||
    typeof current.store_format_minor !== 'number' ||
    current.store_format_minor > READABLE_STORE_FORMAT_MINOR ||
    !generation ||
    !/^\d+$/.test(generation)
  ) {
    throw unreadable()
  }
  const generationDir = join(sessionDir, 'generations', generation)
  const manifest = await readStoreRecord(join(generationDir, 'manifest.json'), signal)
  const projection = await readStoreRecord(join(generationDir, 'projection-state.json'), signal)
  const snapshot = asRecord(projection.snapshot)
  const digests = arrayValue(asRecord(manifest.projection_state)?.chunks).map(String)
  const journal = extractString(asRecord(manifest.recovery_journal_segment)?.path)
  // Both name files to open, so neither may leave the session's folder.
  if (
    !journal ||
    !/^journal\/\d+\.jsonl$/.test(journal) ||
    !digests.every((digest) => /^[0-9a-f]{64}$/.test(digest))
  ) {
    throw unreadable()
  }
  const ops = await readJournalOps(join(sessionDir, journal), signal)
  const envelope = ops.findLast((op) => op.op === 'set_envelope')
  const session = asRecord((envelope ? asRecord(envelope.state) : snapshot)?.session)
  const tokens = asRecord(session?.tokenUsage)?.totalTokens
  const inline = entryRecords(asRecord(snapshot?.history)?.entries)
  const editsEntries = ops.some((op) => op.op !== 'set_envelope')

  async function* entries(): AsyncGenerator<JsonRecord> {
    const held: JsonRecord[] = []
    for (const digest of digests) {
      const chunk = await readChunk(sessionDir, digest, signal)
      if (editsEntries) {
        held.push(...chunk)
      } else {
        yield* chunk
      }
    }
    yield* editsEntries ? replayEntryOps([...held, ...inline], ops) : inline
  }
  return { totalTokens: typeof tokens === 'number' ? tokens : null, entries: entries() }
}
