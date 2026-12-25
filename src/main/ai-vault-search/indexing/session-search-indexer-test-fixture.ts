import '../worker/session-search-worker.test-fixture'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import SyncDatabase from '../../sqlite/sync-database'
import { isolatedScanRoots } from '../../ai-vault/scanner-fixtures/session-scanner-test-fixtures'
import type { SessionSearchClock, SessionSearchTimerHandle } from './session-search-clock'
import type { SessionSearchScanRoots } from '../discovery/session-search-scan-roots'
import { assistantRecord, userRecord } from './session-search-transcript-fixtures'

const CLOCK_EPOCH_MS = 1_740_000_000_000

export class FakeSessionSearchClock implements SessionSearchClock {
  private time = CLOCK_EPOCH_MS
  private nextId = 1
  private nowCalls = 0
  private readonly timers = new Map<number, { at: number; callback: () => void }>()

  /** Simulate elapsed work at each now() call without waiting. */
  costPerNowMs = 0

  onNow: ((call: number) => void) | null = null

  now(): number {
    const at = this.time
    this.time += this.costPerNowMs
    this.onNow?.(++this.nowCalls)
    return at
  }

  setTimeout(callback: () => void, ms: number): SessionSearchTimerHandle {
    const id = this.nextId++
    this.timers.set(id, { at: this.time + ms, callback })
    return id
  }

  clearTimeout(handle: SessionSearchTimerHandle): void {
    this.timers.delete(handle as number)
  }

  advance(ms: number): void {
    this.time += ms
    for (const [id, timer] of [...this.timers].sort((left, right) => left[1].at - right[1].at)) {
      if (timer.at <= this.time) {
        this.timers.delete(id)
        timer.callback()
      }
    }
  }

  get pendingTimers(): number {
    return this.timers.size
  }
}

export type SessionSearchIndexerHarness = {
  root: string
  databasePath: string
  roots: SessionSearchScanRoots
  claudeProjectDir: string
  read: <T>(query: (db: SyncDatabase) => T) => T
  write: <T>(query: (db: SyncDatabase) => T) => T
  cleanup: () => Promise<void>
}

export async function openSessionSearchIndexerHarness(
  name: string
): Promise<SessionSearchIndexerHarness> {
  const root = await mkdtemp(join(tmpdir(), `${name}-`))
  const roots = isolatedScanRoots(root)
  const databasePath = join(root, 'index', 'index.sqlite')
  return {
    root,
    databasePath,
    roots,
    claudeProjectDir: join(roots.claudeProjectsDir, 'project'),
    read: (query) => withConnection(databasePath, true, query),
    write: (query) => withConnection(databasePath, false, query),
    cleanup: () => rm(root, { recursive: true, force: true })
  }
}

function withConnection<T>(
  path: string,
  readonlyConnection: boolean,
  query: (db: SyncDatabase) => T
): T {
  const db = new SyncDatabase(path, { readonly: readonlyConnection })
  try {
    return query(db)
  } finally {
    db.close()
  }
}

export async function writeClaudeTranscript(
  path: string,
  turns: readonly string[],
  sessionId: string
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${claudeLines(turns, sessionId, 0).join('\n')}\n`)
}

export function claudeLines(
  turns: readonly string[],
  sessionId: string,
  startIndex: number
): string[] {
  return turns.flatMap((turn, offset) => [
    userRecord(startIndex + offset * 2, turn, sessionId),
    assistantRecord(startIndex + offset * 2 + 1, `noted: ${turn}`, sessionId)
  ])
}
