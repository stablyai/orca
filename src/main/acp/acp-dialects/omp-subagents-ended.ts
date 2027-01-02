import { readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { ompArtifactDirFor } from '../../ai-vault/scanners/omp/session-scanner-omp-subagent-transcripts'
import {
  openLocalRegularFile,
  readFileHandleBytes
} from '../../filesystem/local-file-io/local-regular-file-read'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { getSystemAwakeClock } from '../../power/awake-clock'

const TAIL_BYTES = 256 * 1024
/** Outlasts what a transcript can't show yet: a woken subagent's first row, or its shutdown. */
const QUIET_MS = 5 * 60_000
const SCAN_OVERLAP = 1024
/** How OMP saves a shell job left running. Quotes inside a row's text are escaped, so text can't match. */
const LEFT_JOB = /"backgroundJobs":\[\{/
/** A subagent that shuts down also hands its background commands to its parent, still running. */
const SUBAGENT_LEFT_JOB = /"backgroundJobs":\[\{|"async":\{"state":"running"[^{}]*"type":"bash"/

type OmpRow = {
  type?: string
  customType?: string
  timestamp?: string
  message?: { stopReason?: string }
  data?: { kind?: string }
}

/** Whether OMP's transcripts show that nothing acted since the turn that ended at `turnEndedAt`, and
 *  that every subagent shut down. Rejects when one can't be read. */
export async function ompSubagentsEnded(sessionId: string, turnEndedAt: number): Promise<boolean> {
  const quietSince = Date.now() - QUIET_MS
  // A subagent woken just before the computer slept has had no time to write.
  if (turnEndedAt > quietSince || !getSystemAwakeClock().settled(QUIET_MS)) {
    return false
  }
  const chat = await resolveSessionFilePath('omp', sessionId, { hostOnly: true })
  if (!chat) {
    return false
  }
  // A subagent can wake the chat's own agent with no word to Orca; its rows are newer than the turn.
  const answer = (await readTail(chat)).rows.find(
    (row) => row.type === 'message' || row.type === 'custom_message'
  )
  if (
    answer?.message?.stopReason !== 'stop' ||
    !(Date.parse(answer.timestamp ?? '') <= turnEndedAt)
  ) {
    return false
  }
  const dir = ompArtifactDirFor(chat)
  const transcripts = (await readdir(dir, { recursive: true })).filter(
    (name) => name.endsWith('.jsonl') && basename(name) !== 'changes.jsonl'
  )
  for (const name of transcripts) {
    const { rows, mtimeMs } = await readTail(join(dir, name))
    const last = rows.next().value
    if (
      last?.customType !== 'session_exit' ||
      last.data?.kind !== 'normal' ||
      mtimeMs > quietSince
    ) {
      return false
    }
  }
  if (await hasRow(chat, LEFT_JOB)) {
    return false
  }
  for (const name of transcripts) {
    if (await hasRow(join(dir, name), SUBAGENT_LEFT_JOB)) {
      return false
    }
  }
  return transcripts.length > 0
}

/** Reads the whole transcript: the row can be far older than its tail. */
async function hasRow(path: string, pattern: RegExp): Promise<boolean> {
  const { handle } = await openLocalRegularFile(path)
  let text = ''
  for await (const chunk of handle.createReadStream({ encoding: 'latin1' })) {
    text = text.slice(-SCAN_OVERLAP) + chunk
    if (pattern.test(text)) {
      return true
    }
  }
  return false
}

/** Newest row first, parsed as it is asked for: the oldest one in the tail is usually cut. */
async function readTail(
  path: string
): Promise<{ rows: Generator<OmpRow, undefined>; mtimeMs: number }> {
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    const start = Math.max(0, stats.size - TAIL_BYTES)
    const tail = await readFileHandleBytes(handle, start, stats.size - start)
    return { rows: newestFirst(tail.toString('utf8')), mtimeMs: stats.mtimeMs }
  } finally {
    await handle.close()
  }
}

function* newestFirst(tail: string): Generator<OmpRow, undefined> {
  for (const line of tail.trimEnd().split('\n').toReversed()) {
    yield JSON.parse(line)
  }
}
