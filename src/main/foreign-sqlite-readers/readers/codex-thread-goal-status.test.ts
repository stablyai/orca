import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import { readCodexThreadGoalStatus } from './codex-thread-goal-status'

const THREAD_GOALS_DDL = `
CREATE TABLE thread_goals (
    thread_id TEXT PRIMARY KEY NOT NULL,
    goal_id TEXT NOT NULL,
    objective TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN (
        'active',
        'paused',
        'blocked',
        'usage_limited',
        'budget_limited',
        'complete'
    )),
    token_budget INTEGER,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    time_used_seconds INTEGER NOT NULL DEFAULT 0,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
);
`

let root: string
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'orca-codex-goal-status-'))
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('readCodexThreadGoalStatus', () => {
  it('reads thread_goals status, follows config.toml sqlite_home, and returns null when absent', () => {
    const emptyHome = join(root, 'empty-home')
    fs.mkdirSync(emptyHome)
    expect(readCodexThreadGoalStatus(emptyHome, null, 'missing-thread')).toEqual({ status: null })

    const sharedStore = join(root, 'shared-store')
    fs.mkdirSync(sharedStore)
    const db = new SyncDatabase(join(sharedStore, 'goals_1.sqlite'))
    db.exec(THREAD_GOALS_DDL)
    db.exec(`
      INSERT INTO thread_goals (thread_id, goal_id, objective, status, created_at_ms, updated_at_ms) VALUES
        ('thread-limit', 'g1', 'obj1', 'usage_limited', 1, 2),
        ('thread-paused', 'g2', 'obj2', 'paused', 1, 2),
        ('thread-blocked', 'g3', 'obj3', 'blocked', 1, 2);
    `)
    db.close()

    const accountHome = join(root, 'account-home')
    fs.mkdirSync(accountHome)
    fs.writeFileSync(
      join(accountHome, 'config.toml'),
      `sqlite_home = ${JSON.stringify(sharedStore)}\n`,
      'utf8'
    )

    expect(readCodexThreadGoalStatus(accountHome, null, 'thread-limit')).toEqual({
      status: 'usage_limited'
    })
    expect(readCodexThreadGoalStatus(accountHome, null, 'thread-paused')).toEqual({
      status: 'paused'
    })
    expect(readCodexThreadGoalStatus(accountHome, null, 'thread-blocked')).toEqual({
      status: 'blocked'
    })
    expect(readCodexThreadGoalStatus(accountHome, null, 'thread-absent')).toEqual({ status: null })
  })
})
