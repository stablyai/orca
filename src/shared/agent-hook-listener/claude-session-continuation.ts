import { open, stat } from 'node:fs/promises'
import { ClaudeContinuationReads } from './claude-continuation-reads'
import { isClaudeSessionId, parseRecord, readJobState } from './claude-job-state'
import path from 'node:path'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../agent-session/lifecycle/agent-session-resume'
import type { AgentHookEventPayload } from './listener-event'
import { scanFileRegionsBackwardAsync } from './reverse-file-region-scan'
import { TRANSCRIPT_CHUNK_BYTES } from './transcript-reader'
import { isCompletedClaudeTurn } from './providers/claude/transcripts/claude-completed-turn'

const FIRST_SCAN_BYTES = 1024 * 1024
// Why: a rescan reads only what was appended, plus enough to re-read a line split at the old end.
const RESCAN_OVERLAP_BYTES = 64 * 1024
const FORK_HEAD_SCAN_BYTES = 256 * 1024
const MAX_CONTINUATION_HOPS = 8
const MAX_REMEMBERED_ENTRIES = 256
// Claude Code skips tagged text (commands, reminders) and interrupt markers when finding prompts.

/**
 * Follows the `continued-in` record Claude Code writes when it forks a pane's session into a
 * daemon job. That job's hooks are declined (#15304), so the pane's own transcript is the only
 * evidence of where the conversation went.
 */
export class ClaudeSessionContinuationTracker {
  /** Last scan per transcript, so an unchanged file is not re-read while its fork is pending. */
  private readonly scanByTranscript = new Map<string, { size: number; pointer?: string }>()
  /** A session `/clear` started inside a job → that job's first session, which names its state dir. */
  private readonly jobSessionBySession = new Map<string, string>()

  readonly requests = new ClaudeContinuationReads()

  resolve(
    session: AgentProviderSessionMetadata,
    current: () => boolean = () => true,
    paneKey = session.transcriptPath ?? session.id
  ): Promise<AgentProviderSessionMetadata | null> {
    return this.requests.run(paneKey, current, (valid) => this.resolveSession(session, valid))
  }

  /** The daemon job a backgrounded session continues in, with the ids `claude attach` takes for it. */
  async resolveJob(
    session: AgentProviderSessionMetadata,
    valid: () => boolean
  ): Promise<{ session: AgentProviderSessionMetadata; attachIds: string[] } | null> {
    const onDisk = (await this.resolveSession(session, valid)) ?? session
    const latest = (await this.findUnwrittenJob(onDisk)) ?? onDisk
    const jobSessionId = this.jobSessionBySession.get(latest.id) ?? latest.id
    return latest.transcriptPath && (await readJobState(latest.transcriptPath, jobSessionId))
      ? { session: latest, attachIds: [jobSessionId, jobSessionId.slice(0, 8)] }
      : null
  }

  /** Claude writes a job's transcript only with its first turn; until then its state vouches for the pointer. */
  private async findUnwrittenJob({
    transcriptPath,
    cwd
  }: AgentProviderSessionMetadata): Promise<AgentProviderSessionMetadata | null> {
    const pointer = transcriptPath && this.scanByTranscript.get(transcriptPath)?.pointer
    if (!pointer) {
      return null
    }
    const jobTranscript = path.join(path.dirname(transcriptPath), `${pointer}.jsonl`)
    const state = await readJobState(transcriptPath, pointer)
    return state?.resumeSessionId === pointer &&
      (state.linkScanPath === undefined || state.linkScanPath === jobTranscript) &&
      !(await isFile(jobTranscript))
      ? normalizeAgentProviderSession({
          key: 'session_id',
          id: pointer,
          transcriptPath: jobTranscript,
          cwd
        })
      : null
  }

  private async resolveSession(
    session: AgentProviderSessionMetadata,
    valid: () => boolean
  ): Promise<AgentProviderSessionMetadata | null> {
    const visited = new Set([session.id])
    let current = session
    for (let hop = 0; hop < MAX_CONTINUATION_HOPS && valid(); hop++) {
      const next = await this.findNextSession(current, valid)
      if (!next || visited.has(next.id)) {
        break
      }
      visited.add(next.id)
      current = next
    }
    return current === session || !valid() ? null : current
  }

  private async findNextSession(
    session: AgentProviderSessionMetadata,
    valid: () => boolean
  ): Promise<AgentProviderSessionMetadata | null> {
    const transcriptPath = session.transcriptPath
    if (session.key !== 'session_id' || !transcriptPath?.endsWith('.jsonl')) {
      return null
    }
    // Why before the size memo: after `/clear` the old transcript stops growing, so only the job's
    // state says where the conversation went.
    const jobSessionId = this.jobSessionBySession.get(session.id) ?? session.id
    const cleared = await resolveClearedJobSession(transcriptPath, jobSessionId, session)
    if (!valid()) {
      return null
    }
    if (cleared) {
      remember(this.jobSessionBySession, cleared.id, jobSessionId)
      return cleared
    }
    let size: number
    try {
      size = (await stat(transcriptPath)).size
    } catch {
      return null
    }
    const scan = this.scanByTranscript.get(transcriptPath)
    let pointer = scan?.pointer
    if (scan?.size !== size) {
      const isRescan = scan !== undefined && scan.size < size
      const found = await readContinuationPointer(
        transcriptPath,
        session.id,
        isRescan
          ? Math.min(FIRST_SCAN_BYTES, size - scan.size + RESCAN_OVERLAP_BYTES)
          : FIRST_SCAN_BYTES,
        valid
      )
      if (!valid()) {
        return null
      }
      // Why keep the old pointer on an empty rescan: only the appended bytes were read.
      pointer =
        found === undefined &&
        isRescan &&
        size - scan.size + RESCAN_OVERLAP_BYTES <= FIRST_SCAN_BYTES
          ? scan.pointer
          : (found ?? undefined)
      remember(this.scanByTranscript, transcriptPath, { size, pointer })
    }
    // Why retry a remembered pointer: its fork may reach disk after the old file stops growing.
    return pointer ? resolveForkedSession(transcriptPath, pointer, session.cwd) : null
  }
}

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > MAX_REMEMBERED_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) {
      break
    }
    map.delete(oldest)
  }
}

/** The fork a pane's Claude row should now point at. A fork another pane reports belongs to that
 *  pane, whose own hooks keep it current. */
export async function resolvePaneClaudeContinuation(
  tracker: ClaudeSessionContinuationTracker,
  rows: ReadonlyMap<string, AgentHookEventPayload>,
  paneKey: string,
  current: () => boolean = () => true
): Promise<AgentProviderSessionMetadata | null> {
  const row = rows.get(paneKey)
  if (
    !row?.providerSession ||
    row.payload.agentType !== 'claude' ||
    row.providerSessionOnly ||
    row.structuredHost
  ) {
    return null
  }
  const next = await tracker.resolve(
    row.providerSession,
    () => current() && rows.get(paneKey) === row,
    paneKey
  )
  if (rows.get(paneKey) !== row) {
    return null
  }
  if (!next) {
    return null
  }
  return heldByAnotherPane(rows, paneKey, next.id) ? null : next
}

export function heldByAnotherPane(
  rows: ReadonlyMap<string, AgentHookEventPayload>,
  paneKey: string,
  sessionId: string
): boolean {
  return [...rows].some(
    ([otherPaneKey, other]) => otherPaneKey !== paneKey && other.providerSession?.id === sessionId
  )
}

/** The newest pointer out of `sessionId`, or null when a later turn continued this session
 *  instead (close to Claude Code's own reader); undefined when the scan saw neither. */
async function readContinuationPointer(
  transcriptPath: string,
  sessionId: string,
  maxScanBytes: number,
  valid: () => boolean
): Promise<string | null | undefined> {
  return (
    await scanFileRegionsBackwardAsync<{ pointer: string | null }>(
      transcriptPath,
      { chunkBytes: TRANSCRIPT_CHUNK_BYTES, maxScanBytes },
      (region) => {
        const lines = region.toString('utf8').split('\n')
        for (let index = lines.length - 1; index >= 0; index--) {
          const text = lines[index]
          if (
            !text.includes('"continued-in"') &&
            !text.includes('"type":"user"') &&
            !text.includes('"type":"assistant"')
          ) {
            continue
          }
          const record = parseRecord(text.trim())
          if (
            record?.type === 'continued-in' &&
            record.sessionId === sessionId &&
            isClaudeSessionId(record.continuedInSessionId)
          ) {
            return { pointer: record.continuedInSessionId }
          }
          if (record && isCompletedClaudeTurn(record)) {
            return { pointer: null }
          }
        }
        return undefined
      },
      valid
    )
  )?.pointer
}

async function resolveForkedSession(
  transcriptPath: string,
  forkedSessionId: string,
  cwd: string | undefined
): Promise<AgentProviderSessionMetadata | null> {
  const forkedPath = await findForkedTranscript(transcriptPath, forkedSessionId)
  if (!forkedPath || !(await forkHeadNamesSession(forkedPath, forkedSessionId))) {
    return null
  }
  return normalizeAgentProviderSession({
    key: 'session_id',
    id: forkedSessionId,
    transcriptPath: forkedPath,
    cwd
  })
}

/** The fork lives beside the old transcript; the job's state names it when the file is not `<id>.jsonl`. */
async function findForkedTranscript(
  transcriptPath: string,
  sessionId: string
): Promise<string | undefined> {
  const byId = path.join(path.dirname(transcriptPath), `${sessionId}.jsonl`)
  if (await isFile(byId)) {
    return byId
  }
  const state = await readJobState(transcriptPath, sessionId)
  return state &&
    isSiblingTranscript(transcriptPath, state.linkScanPath) &&
    (await isFile(state.linkScanPath))
    ? state.linkScanPath
    : undefined
}

/** `/clear` inside a job starts a new transcript without writing `continued-in`; the job's state
 *  keeps its first session id and names the current one as `resumeSessionId`. */
async function resolveClearedJobSession(
  transcriptPath: string,
  jobSessionId: string,
  session: AgentProviderSessionMetadata
): Promise<AgentProviderSessionMetadata | null> {
  const state = await readJobState(transcriptPath, jobSessionId)
  if (
    !state ||
    !isClaudeSessionId(state.resumeSessionId) ||
    state.resumeSessionId === session.id ||
    !isSiblingTranscript(transcriptPath, state.linkScanPath) ||
    !(await isFile(state.linkScanPath)) ||
    !(await forkHeadNamesSession(state.linkScanPath, state.resumeSessionId))
  ) {
    return null
  }
  return normalizeAgentProviderSession({
    key: 'session_id',
    id: state.resumeSessionId,
    transcriptPath: state.linkScanPath,
    cwd: session.cwd
  })
}

function isSiblingTranscript(transcriptPath: string, candidate: unknown): candidate is string {
  return (
    typeof candidate === 'string' &&
    path.dirname(candidate) === path.dirname(transcriptPath) &&
    isClaudeSessionId(path.basename(candidate, '.jsonl')) &&
    path.extname(candidate) === '.jsonl'
  )
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isFile()
  } catch {
    return false
  }
}

/** The fork's own records must carry the new id; a stray file under that name proves nothing. */
async function forkHeadNamesSession(forkedPath: string, sessionId: string): Promise<boolean> {
  let head: string
  try {
    const handle = await open(forkedPath, 'r')
    try {
      const buffer = Buffer.alloc(FORK_HEAD_SCAN_BYTES)
      const { bytesRead: read } = await handle.read(buffer, 0, FORK_HEAD_SCAN_BYTES, 0)
      head = buffer.subarray(0, read).toString('utf8')
    } finally {
      await handle.close()
    }
  } catch {
    return false
  }
  // Why a substring: a huge first record would not parse inside the head window.
  return head.includes(`"sessionId":"${sessionId}"`)
}
