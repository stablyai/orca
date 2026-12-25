import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeCodexStateDbBackfillStatus } from '../../codex/history/index/codex-state-db-test-fixture'
import { parseCodexStateDbBackfillRead } from '../codex-state-db-backfill-result'
import { readCodexStateDbBackfillInWorker } from './codex-state-db-backfill'

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-state-db-backfill-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function read(home: string, sqliteHomeEnv: string | null = null, countSessions = true) {
  // Round-trip through the boundary parser the main-side client applies.
  return parseCodexStateDbBackfillRead(
    readCodexStateDbBackfillInWorker({
      codexHomePath: home,
      sqliteHomeEnv,
      countSessions
    })
  )
}

describe('readCodexStateDbBackfillInWorker', () => {
  it('reports an incomplete backfill as pending', () => {
    writeCodexStateDbBackfillStatus(root, 'running')
    expect(read(root)).toMatchObject({
      status: { kind: 'incomplete' },
      pending: 'pending'
    })
  })

  it('reports a complete backfill as not pending', () => {
    writeCodexStateDbBackfillStatus(root, 'complete')
    expect(read(root)).toMatchObject({
      status: { kind: 'complete' },
      pending: 'not-pending'
    })
  })

  it('uses the CODEX_SQLITE_HOME passed from main', () => {
    const sqliteHome = join(root, 'sqlite')
    writeCodexStateDbBackfillStatus(sqliteHome, 'running')
    const home = join(root, 'home')
    mkdirSync(home)
    expect(read(home)?.status.kind).toBe('missing')
    expect(read(home, sqliteHome)?.pending).toBe('pending')
  })

  it('counts sessions for an untracked index only when asked', () => {
    const day = join(root, 'sessions', '2026', '12', '08')
    mkdirSync(day, { recursive: true })
    for (let i = 0; i < 100; i += 1) {
      writeFileSync(join(day, `rollout-${i}.jsonl`), '')
    }
    expect(read(root)).toEqual({
      status: { kind: 'missing' },
      pending: 'pending'
    })
    expect(read(root, null, false)).toEqual({
      status: { kind: 'missing' },
      pending: null
    })
  })
})
