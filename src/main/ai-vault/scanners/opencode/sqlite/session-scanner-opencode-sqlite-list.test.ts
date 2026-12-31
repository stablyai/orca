import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { splitOpenCodeSqliteCandidate } from '#shared/agent-session/lifecycle/provider-handles/opencode-sqlite-session-path'
import type { AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import SyncDatabase from '../../../../sqlite/sync-database'
import { listOpenCodeSqliteSessions } from './session-scanner-opencode-sqlite-list'

type TestSessionRow = {
  id: string
  parentId: string | null
  taskType: string | null
  timeUpdated: number
  timeArchived?: number
}

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-opencode-list-'))
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

const zcodeRows: TestSessionRow[] = [
  { id: 'regular', parentId: null, taskType: null, timeUpdated: 100 },
  { id: 'fork', parentId: 'regular', taskType: 'fork', timeUpdated: 200 },
  { id: 'subagent', parentId: 'regular', taskType: 'subagent', timeUpdated: 300 },
  { id: 'child-without-task-type', parentId: 'regular', taskType: null, timeUpdated: 400 },
  {
    id: 'archived-fork',
    parentId: 'regular',
    taskType: 'fork',
    timeUpdated: 500,
    timeArchived: 500
  }
]

function writeStore(dbPath: string, rows: readonly TestSessionRow[], withTaskType: boolean): void {
  const db = new SyncDatabase(dbPath)
  try {
    db.exec(
      `CREATE TABLE session (
         id TEXT PRIMARY KEY, parent_id TEXT, ${withTaskType ? 'task_type TEXT,' : ''}
         time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER
       )`
    )
    const taskTypeColumn = withTaskType ? ', task_type' : ''
    const taskTypeMark = withTaskType ? ', ?' : ''
    const insert = db.prepare(
      `INSERT INTO session (id, parent_id${taskTypeColumn}, time_created, time_updated, time_archived)
       VALUES (?, ?${taskTypeMark}, ?, ?, ?)`
    )
    for (const row of rows) {
      const times = [row.timeUpdated, row.timeUpdated, row.timeArchived ?? null]
      const values = withTaskType
        ? [row.id, row.parentId, row.taskType, ...times]
        : [row.id, row.parentId, ...times]
      insert.run(...values)
    }
  } finally {
    db.close()
  }
}

async function listedSessionIds(
  agent: 'zcode' | 'opencode',
  dbPath: string
): Promise<string[]> {
  const issues: AiVaultScanIssue[] = []
  const candidates = await listOpenCodeSqliteSessions({
    dbPaths: [dbPath],
    limit: 100,
    issues,
    agent
  })
  expect(issues).toEqual([])
  return candidates.map((candidate) => {
    const parsed = splitOpenCodeSqliteCandidate(candidate.file.path, agent)
    if (!parsed) {
      throw new Error(`unexpected candidate path: ${candidate.file.path}`)
    }
    return parsed.sessionId
  })
}

it('lists ZCode user forks while subagents and archived forks stay hidden', async () => {
  const dbPath = join(root, 'db.sqlite')
  writeStore(dbPath, zcodeRows, true)
  await expect(listedSessionIds('zcode', dbPath)).resolves.toEqual(['fork', 'regular'])
})

it('keeps hiding every child row for OpenCode stores with a task_type column', async () => {
  const dbPath = join(root, 'opencode.db')
  writeStore(dbPath, zcodeRows, true)
  await expect(listedSessionIds('opencode', dbPath)).resolves.toEqual(['regular'])
})

it('keeps hiding child rows for ZCode stores without a task_type column', async () => {
  const dbPath = join(root, 'db.sqlite')
  writeStore(dbPath, zcodeRows, false)
  await expect(listedSessionIds('zcode', dbPath)).resolves.toEqual(['regular'])
})
