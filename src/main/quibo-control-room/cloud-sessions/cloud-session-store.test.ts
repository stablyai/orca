import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { withCloudSessionWork } from './cloud-session-service'
import {
  listCloudSessionRecords,
  registerCloudSession,
  saveCloudSessionRecord
} from './cloud-session-store'

const ID = 'session_01AbCdEfGhJkMnPqRsTuVwXy'
let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'quibo-cloud-sessions-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

it('keeps the known PR when a session is recorded again, and skips unreadable files', async () => {
  const project = { projectPath: '/work/shop', repo: 'acme/shop' }
  const first = await registerCloudSession({ id: ID, ticket: 'T-1', ...project }, dir)
  await saveCloudSessionRecord(
    { ...first, status: 'merged', branch: 'claude/task-a', prNumber: 7 },
    dir
  )
  await registerCloudSession({ id: ID, ticket: null, ...project }, dir)
  await writeFile(join(dir, 'broken.json'), '{"id":')

  expect(await listCloudSessionRecords(dir)).toEqual([
    {
      id: ID,
      ticket: 'T-1',
      projectPath: '/work/shop',
      repo: 'acme/shop',
      recordedAt: first.recordedAt,
      status: 'merged',
      branch: 'claude/task-a',
      prNumber: 7
    }
  ])
})

it('never writes a file for an invalid session id', async () => {
  await expect(
    registerCloudSession({ id: '../escape', ticket: null, projectPath: '/', repo: null }, dir)
  ).rejects.toThrow('Not a Claude cloud session id.')
  expect(await readdir(dir)).toEqual([])
})

it('shows unknown when GitHub cannot confirm the work, except for a merged PR', async () => {
  const record = await registerCloudSession(
    { id: ID, ticket: null, projectPath: '/work/notes', repo: null },
    dir
  )
  const open = { ...record, status: 'open' as const, branch: 'claude/task-a', prNumber: 7 }
  expect(withCloudSessionWork(open, null).status).toBe('unknown')
  expect(withCloudSessionWork(open, new Map()).status).toBe('unknown')
  expect(withCloudSessionWork({ ...open, status: 'merged' }, null).status).toBe('merged')
})
