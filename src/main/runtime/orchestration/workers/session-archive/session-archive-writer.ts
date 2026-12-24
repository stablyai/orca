import { errorMessage } from '#shared/errors/error-message'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  claimNextArchiveTurn,
  getSessionArchiveDispatch,
  noteArchiveTurnPacked
} from '../../db/session-archive/session-archive-records'
import type { WorkerResumeSession } from '../../db/dispatch-context/worker-follow-up-lineage'
import { captureWorktree } from './session-archive-git'
import { bundleCapture, type BundleBasis } from './session-archive-bundle'
import { emitTurnSnapshot } from './turn-snapshot-hooks'
import { turnSnapshotOf } from './turn-snapshot-capture'
import { isImportedArchive } from './session-archive-owner'
import {
  SESSION_ARCHIVE_MANIFEST_FILE,
  SESSION_ARCHIVE_MANIFEST_VERSION,
  type SessionArchiveManifest
} from './session-archive-manifest'
import {
  abandonTurn,
  beginTurn,
  checksumTurnFiles,
  commitTurn,
  dispatchArchiveDir,
  openSessionArchiveRoot,
  readLatestTurn
} from './session-archive-store'
import {
  packTranscript,
  transcriptRootForAgent,
  type AgentHistoryRoots
} from './session-archive-transcript'

export type WorkerTurnArchiveInput = {
  db: OrchestrationDb
  userDataPath: string
  roots: AgentHistoryRoots
  dispatchId: string
  worktreePath: string
  baseBranch: string | null
  repoSelector: string | null
  launch: SessionArchiveManifest['launch']
  /** Null for a workspace move's own archive: the worktree alone, no conversation. */
  session: WorkerResumeSession | null
  unsentMail: SessionArchiveManifest['unsentMail']
  /** False once the agent left the rest this turn was captured at; such a capture is torn. */
  stillAtFence: () => boolean
  /** A move's target-confirmed basis; a turn archive leaves it out. */
  moveBasis?: readonly string[]
}

export type WorkerTurnArchiveResult =
  | { archived: true; dir: string; manifest: SessionArchiveManifest }
  | {
      archived: false
      reason: 'not_tracked' | 'fenced' | 'unsupported_agent' | 'moved_on' | 'unchanged' | 'failed'
      error?: string
    }

type Flight = { running: Promise<WorkerTurnArchiveResult>; next: WorkerTurnArchiveInput | null }
// One pack per Dispatch at a time; fences that arrive meanwhile coalesce into one more pack.
const flights = new Map<string, Flight>()

/** Resolves once no pack of this Dispatch is running or queued. */
export async function archiveIdle(dispatchId: string): Promise<void> {
  for (let flight = flights.get(dispatchId); flight; flight = flights.get(dispatchId)) {
    await flight.running
  }
}

/** Archives the turn that just ended. Never rejects: a failed pack is recorded and the worker goes on. */
export function archiveWorkerTurn(input: WorkerTurnArchiveInput): Promise<WorkerTurnArchiveResult> {
  const flight = flights.get(input.dispatchId)
  if (flight) {
    flight.next = input
    return flight.running
  }
  const started: Flight = { running: Promise.resolve(skipped('fenced')), next: null }
  flights.set(input.dispatchId, started)
  started.running = runFlight(input, started)
  return started.running
}

async function runFlight(
  input: WorkerTurnArchiveInput,
  flight: Flight
): Promise<WorkerTurnArchiveResult> {
  let current: WorkerTurnArchiveInput | null = input
  let result: WorkerTurnArchiveResult = skipped('fenced')
  try {
    while (current) {
      flight.next = null
      result = await packTurnSafely(current)
      current = flight.next
    }
    return result
  } finally {
    flights.delete(input.dispatchId)
  }
}

async function packTurnSafely(input: WorkerTurnArchiveInput): Promise<WorkerTurnArchiveResult> {
  try {
    return await packTurn(input)
  } catch (error) {
    const message = errorMessage(error)
    try {
      noteArchiveTurnPacked(input.db, input.dispatchId, message)
    } catch {
      // The database may be closing; the warning below still records it.
    }
    console.warn('[orchestration] archiving a worker turn failed', input.dispatchId, message)
    return { archived: false, reason: 'failed', error: message }
  }
}

async function packTurn(input: WorkerTurnArchiveInput): Promise<WorkerTurnArchiveResult> {
  const record = getSessionArchiveDispatch(input.db, input.dispatchId)
  const { session } = input
  const root = session ? transcriptRootForAgent(session.agent) : null
  if (!record) {
    return skipped('not_tracked')
  }
  if (session && !root) {
    return skipped('unsupported_agent')
  }
  if (record.state !== 'active') {
    return skipped('fenced')
  }
  const archiveRoot = await openSessionArchiveRoot(input.userDataPath)
  const dispatchDir = dispatchArchiveDir(archiveRoot, record.task_id, input.dispatchId)
  const staging = await beginTurn(dispatchDir)
  try {
    const providerSession = session?.providerSession ?? null
    // Capture first, while the agent rests; the slow bundle and checksums follow.
    const repo = await captureWorktree(input.worktreePath, staging, input.baseBranch)
    const transcript =
      session && providerSession && root
        ? await packTranscript({
            staging,
            root,
            sessionId: providerSession.id,
            transcriptPath: requireTranscriptPath(session),
            roots: input.roots
          })
        : null
    if (!input.stillAtFence()) {
      await abandonTurn(staging)
      return skipped('moved_on')
    }
    emitTurnSnapshot(
      turnSnapshotOf(repo, {
        dispatchId: input.dispatchId,
        taskId: record.task_id,
        worktreePath: input.worktreePath
      })
    )
    const previous = await readLatestTurn(dispatchDir)
    // A move packs anew: the last turn's bundle was cut against this host's remote branches.
    const basis: BundleBasis = input.moveBasis ?? null
    if (
      basis === null &&
      previous &&
      sameTurnContent(previous.manifest, repo.tree, transcript?.digest ?? null)
    ) {
      await abandonTurn(staging)
      return skipped('unchanged')
    }
    const packed = await bundleCapture(input.worktreePath, staging, repo, basis)
    const turn = (await isImportedArchive(dispatchDir))
      ? null
      : claimNextArchiveTurn(input.db, input.dispatchId)
    if (turn === null) {
      await abandonTurn(staging)
      return skipped('fenced')
    }
    const manifest: SessionArchiveManifest = {
      version: SESSION_ARCHIVE_MANIFEST_VERSION,
      rootId: archiveRoot.rootId,
      taskId: record.task_id,
      dispatchId: input.dispatchId,
      generation: record.generation,
      turn,
      packedAt: new Date().toISOString(),
      launch: input.launch,
      providerSessionId: providerSession?.id ?? null,
      providerSessionKey: providerSession?.key ?? null,
      cwd: providerSession?.cwd ?? input.worktreePath,
      repoSelector: input.repoSelector,
      repo: packed,
      transcript:
        transcript && root ? { root, files: transcript.files, digest: transcript.digest } : null,
      unsentMail: input.unsentMail,
      files: await checksumTurnFiles(staging)
    }
    // The manifest goes in last: a turn without one is never read.
    await writeFile(join(staging, SESSION_ARCHIVE_MANIFEST_FILE), JSON.stringify(manifest), {
      mode: 0o600
    })
    const dir = await commitTurn(dispatchDir, staging, turn)
    noteArchiveTurnPacked(input.db, input.dispatchId, null)
    return { archived: true, dir, manifest }
  } catch (error) {
    await abandonTurn(staging).catch(() => undefined)
    throw error
  }
}

function sameTurnContent(
  previous: SessionArchiveManifest,
  tree: string,
  digest: string | null
): boolean {
  return previous.repo.tree === tree && (previous.transcript?.digest ?? null) === digest
}

function requireTranscriptPath(session: WorkerResumeSession): string {
  const path = session.providerSession.transcriptPath
  if (!path) {
    throw new Error('The agent reported no transcript for this session.')
  }
  return path
}

function skipped(
  reason: Exclude<WorkerTurnArchiveResult, { archived: true }>['reason']
): WorkerTurnArchiveResult {
  return { archived: false, reason }
}
