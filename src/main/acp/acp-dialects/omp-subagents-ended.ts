import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isOmpSubagentTranscriptFileName,
  ompArtifactDirFor
} from '../../ai-vault/scanners/omp/session-scanner-omp-subagent-transcripts'
import {
  openLocalRegularFile,
  readFileHandleBytes
} from '../../filesystem/local-file-io/local-regular-file-read'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import { getSystemAwakeClock } from '../../power/awake-clock'

const TAIL_BYTES = 256 * 1024
/** Outlasts what a transcript can't show yet: a woken subagent's first row, or its shutdown. */
const QUIET_MS = 5 * 60_000
/** What OMP keeps beside its subagents' transcripts (artifacts-dir-entries.ts). */
const NOT_A_SUBAGENT =
  /^(?:annotation-drafts|blobs|btw-history|changes\.jsonl|local|mcp|url-search)$/
/** What OMP adds with no agent acting: a finished job, and `eval` state after compacting. */
const NOT_AN_ACTION = /^(?:async-result|eval-state-context)$/

type OmpRow = {
  type?: string
  customType?: string
  timestamp?: string
  message?: { customType?: string; stopReason?: string }
  data?: { kind?: string }
} | null

/**
 * Whether OMP's transcripts show the chat idle since `turn`, the last one Orca saw end, and every
 * subagent it ran shut down. Rejects when one can't be read, or its last row was cut off.
 */
export async function ompSubagentsEnded(
  sessionId: string,
  turn: { sentAt: number; endedAt: number }
): Promise<boolean> {
  const quietSince = Date.now() - QUIET_MS
  // While the computer slept, so did a subagent that was about to write. Asked again after the reads.
  if (turn.endedAt > quietSince || !getSystemAwakeClock().settled(QUIET_MS)) {
    return false
  }
  const chat = await resolveSessionFilePath('omp', sessionId, { hostOnly: true })
  if (!chat || !(await endsWithAnswerOf(turn, chat))) {
    return false
  }
  const transcripts = await subagentTranscripts(ompArtifactDirFor(chat))
  for (const transcript of transcripts) {
    const { lines, mtimeMs } = await readTail(transcript)
    const last: OmpRow = JSON.parse(lines.at(-1) ?? '')
    const exited = last?.customType === 'session_exit' && last.data?.kind === 'normal'
    if (!exited || mtimeMs > quietSince) {
      return false
    }
  }
  return transcripts.length > 0 && getSystemAwakeClock().settled(QUIET_MS)
}

/** A subagent's message makes the chat's agent work with no word to Orca, but not unrecorded. */
async function endsWithAnswerOf(
  { sentAt, endedAt }: { sentAt: number; endedAt: number },
  chat: string
): Promise<boolean> {
  const { lines } = await readTail(chat)
  for (const line of lines.toReversed()) {
    const row: OmpRow = JSON.parse(line)
    const acted = row?.type === 'message' || row?.type === 'custom_message'
    if (acted && !NOT_AN_ACTION.test(row.message?.customType ?? row.customType ?? '')) {
      const at = Date.parse(row.timestamp ?? '')
      return row.message?.stopReason === 'stop' && at >= sentAt && at <= endedAt
    }
  }
  return false
}

async function subagentTranscripts(dir: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (NOT_A_SUBAGENT.test(entry.name)) {
      continue
    }
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      found.push(...(await subagentTranscripts(path)))
    } else if (isOmpSubagentTranscriptFileName(entry.name, entry.isFile())) {
      found.push(path)
    }
  }
  return found
}

async function readTail(path: string): Promise<{ lines: string[]; mtimeMs: number }> {
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    const start = Math.max(0, stats.size - TAIL_BYTES)
    const tail = await readFileHandleBytes(handle, start, stats.size - start)
    return { lines: tail.toString('utf8').trimEnd().split('\n'), mtimeMs: stats.mtimeMs }
  } finally {
    await handle.close()
  }
}
