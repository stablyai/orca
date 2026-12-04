import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../../sqlite/sync-database'
import { it, expect } from 'vitest'
import type { AiVaultListArgs } from '../../../shared/ai-vault/contracts/ai-vault-types'
import { indexedAiVaultHostReader } from '../../../shared/ai-vault/sync/session-index'
import { SessionIndexStore } from './session-index-store'
import { conditionalAiVaultListResult } from './session-list-fingerprint'
import {
  historySession,
  listResult
} from '../structured-sessions/structured-session-ownership.test-support'

it('resumes an ordered host view across a restart and repairs a missing row from a full snapshot', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-session-index-'))
  const path = join(directory, 'index.sqlite')
  let store = new SessionIndexStore(path)
  try {
    const alice = historySession({ id: 'a', totalTokens: 11 })
    const bob = historySession({ id: 'b', totalTokens: 20 })
    const first = { ...listResult(), sessions: [alice, bob], hiddenRowCount: 2 }
    store.record('project', first, store.beginScan('project'))
    store.close()
    store = new SessionIndexStore(path)
    const base = store.read('project')!
    expect(base.sessions).toEqual(first.sessions)
    expect(base.hiddenRowCount).toBe(2)
    const reader = indexedAiVaultHostReader()
    let current = base
    const read = (args: AiVaultListArgs) =>
      Promise.resolve(
        conditionalAiVaultListResult(current, args.afterFingerprint, args.force, args.sessionIndex)
      )
    await reader('host', {}, read)
    const repair = indexedAiVaultHostReader()
    await repair('host', {}, read)
    const newRows = [{ ...bob, totalTokens: 41 }, alice]
    current = store.record('project', { ...first, sessions: newRows }, store.beginScan('project'))
    const sent = conditionalAiVaultListResult(
      current,
      conditionalAiVaultListResult(base, null).fingerprint,
      false,
      base.sessionIndex
    )
    expect(sent.sessionDelta?.order).toEqual([-1, 0])
    expect(sent.sessions).toEqual([newRows[0]])
    const incremental = await reader('host', {}, async (args) => {
      const reply = await read(args)
      if (!reply.sessionDelta) {
        throw new Error('Only the delta is available')
      }
      return reply
    })
    expect(incremental.sessions).toEqual(newRows)
    let droppedRow = false
    const repaired = await repair('host', {}, async (args) => {
      const reply = await read(args)
      if (reply.sessionDelta) {
        expect(reply.sessions).toEqual([newRows[0]])
        droppedRow = true
        return { ...reply, sessions: [] }
      }
      expect(droppedRow).toBe(true)
      expect(args.force).toBe(true)
      expect(args.sessionIndex).toBeUndefined()
      expect(args.afterFingerprint).toBeNull()
      return reply
    })
    expect(repaired.sessions).toEqual(newRows)
    const db = new SyncDatabase(path)
    try {
      db.exec("UPDATE views SET hidden_row_count=1 WHERE scope='project'")
      expect(() => store.read('project')).toThrow('Invalid session index digest')
      db.exec("UPDATE views SET hidden_row_count=2, project_revision=-1 WHERE scope='project'")
      expect(() => store.read('project')).toThrow('Invalid session index revisions')
      db.exec("UPDATE views SET revision=1000, project_revision=2 WHERE scope='project'")
      expect(() => store.read('project')).toThrow('Invalid session index revisions')
      store.record('project', first, store.beginScan('project'))
      expect(store.read('project')).toMatchObject({
        sessions: first.sessions,
        sessionIndex: { hostIndex: 3, projectIndex: 1 }
      })
    } finally {
      db.close()
    }
    const ticket = store.beginScan('project')
    store.invalidate()
    expect(() => store.record('project', first, ticket)).toThrow('cancelled')
    expect(store.read('project')).toBeNull()
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('commits overlapping scans of independent projects and rejects a superseded scan of the same project', () => {
  const store = new SessionIndexStore(':memory:')
  try {
    const first = listResult()
    store.record('a', first, store.beginScan('a'))
    store.record('b', first, store.beginScan('b'))
    const old = store.beginScan('a')
    const a = store.beginScan('a')
    const b = store.beginScan('b')
    store.record('a', { ...first, hiddenRowCount: 1 }, a)
    store.record('b', { ...first, hiddenRowCount: 2 }, b)
    store.record('a', first, old)
    expect(store.read('a')).toMatchObject({
      hiddenRowCount: 1,
      sessionIndex: { hostIndex: 3, projectIndex: 2 }
    })
    expect(store.read('b')).toMatchObject({
      hiddenRowCount: 2,
      sessionIndex: { hostIndex: 4, projectIndex: 2 }
    })
  } finally {
    store.close()
  }
})

it('keeps the latest successful observation across scanner connections even when its contents did not change', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-session-index-race-'))
  const path = join(directory, 'index.sqlite')
  const first = new SessionIndexStore(path)
  const second = new SessionIndexStore(path)
  const corrupt = new SyncDatabase(path)
  try {
    const original = listResult()
    const intermediate = { ...original, sessions: [historySession({ id: 'transient' })] }
    const latest = { ...original, scannedAt: '2026-08-12T00:00:00.000Z' }
    const base = first.record('project', original, first.beginScan('project'))

    const staleBodyScan = first.beginScan('project')
    corrupt.exec("UPDATE rows SET body='{}' WHERE scope='project'")
    expect(() => first.read('project')).toThrow('Invalid cached session digest')
    const restored = second.record('project', original, second.beginScan('project'))
    expect(restored.sessionIndex).toEqual(base.sessionIndex)
    expect(first.read('project')).toEqual(base)
    expect(first.record('project', intermediate, staleBodyScan)).toEqual(base)

    const early = first.beginScan('project')
    second.record('project', latest, second.beginScan('project'))
    const superseded = first.record('project', intermediate, early)
    expect(superseded).toEqual({ ...latest, sessionIndex: base.sessionIndex })
    expect(first.read('project')).toEqual(superseded)

    const change = first.beginScan('project')
    const reversion = second.beginScan('project')
    first.record('project', intermediate, change)
    second.record('project', latest, reversion)
    expect(first.read('project')).toMatchObject({
      sessions: latest.sessions,
      sessionIndex: { hostIndex: 3, projectIndex: 3 }
    })

    const successful = first.beginScan('project')
    second.record('project', { ...latest, cancelled: true }, second.beginScan('project'))
    first.record('project', intermediate, successful)
    corrupt.exec("UPDATE meta SET value='4.0' WHERE key='revision'")
    expect(second.read('project')?.sessions).toEqual(intermediate.sessions)

    const abandoned = first.beginScan('other')
    corrupt.exec("UPDATE meta SET value='broken' WHERE key='revision'")
    expect(() => first.read('project')).toThrow('Invalid shared session index revision')
    const rebuilt = second.record('new', original, second.beginScan('new'))
    expect(rebuilt.sessionIndex).toMatchObject({ hostIndex: 1, projectIndex: 1 })
    expect(first.read('new')).toEqual(rebuilt)
    expect(first.read('project')).toBeNull()
    expect(() => first.record('other', intermediate, abandoned)).toThrow('cancelled')
  } finally {
    corrupt.close()
    second.close()
    first.close()
    await rm(directory, { recursive: true, force: true })
  }
})

it('preserves active scans across view eviction and revokes them on explicit invalidation', () => {
  const store = new SessionIndexStore(':memory:')
  try {
    const result = listResult()
    const obsolete = store.beginScan('1')
    for (let n = 1; n <= 8; n++) {
      const key = String(n)
      store.record(key, { ...result, scannedAt: `2026-08-0${key}` }, store.beginScan(key))
    }
    const evicted = store.beginScan('1')
    const cold = store.beginScan('cold')
    store.record('9', result, store.beginScan('9'))
    expect(store.read('1')).toBeNull()
    expect(() => store.record('1', result, obsolete)).toThrow('cancelled')
    store.record('1', { ...result, hiddenRowCount: 3 }, evicted)
    expect(store.read('1')?.hiddenRowCount).toBe(3)
    expect(store.read('2')).toBeNull()
    store.record('cold', result, cold)
    expect(store.read('cold')?.sessions).toEqual(result.sessions)

    const beforeScopeRemoval = store.beginScan('new')
    const live = store.beginScan('live')
    store.invalidate('new')
    expect(() => store.record('new', result, beforeScopeRemoval)).toThrow('cancelled')
    store.record('live', result, live)
    expect(store.read('live')?.sessions).toEqual(result.sessions)

    const beforeGlobalRemoval = store.beginScan('new')
    store.invalidate()
    expect(() => store.record('new', result, beforeGlobalRemoval)).toThrow('cancelled')
    expect(store.read('new')).toBeNull()
  } finally {
    store.close()
  }
})

it('retains only unreadable directory rows across a restart and accepts a complete in-flight cold scan', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-partial-session-index-'))
  const path = join(directory, 'catalog.sqlite')
  let store = new SessionIndexStore(path)
  try {
    const held = historySession({ id: 'held', filePath: '/sessions/offline/a', cwd: '/work' })
    const unrelated = historySession({
      id: 'unrelated',
      filePath: '/sessions/offline/b',
      cwd: '/other'
    })
    const removed = historySession({
      id: 'removed',
      filePath: '/sessions/offline-old/c',
      cwd: '/work'
    })
    const created = historySession({ id: 'created', filePath: '/sessions/live/d', cwd: '/work' })
    const complete = { ...listResult(), sessions: [held, unrelated, removed] }
    const partial = {
      ...complete,
      sessions: [created],
      issues: [
        {
          agent: held.agent,
          path: '/sessions/offline',
          kind: 'scope' as const,
          unreadableDirectory: true as const,
          message: 'EACCES'
        }
      ]
    }
    const query = { scopeOnly: true, scopePaths: ['/work'], fullScopes: ['full'] }
    const pending = store.beginScan('full')
    store.record('full', { ...partial, sessions: [] }, store.beginScan('full'), { fullScopes: [] })
    expect(store.read('full')).toBeNull()
    store.record('full', complete, pending)

    const result = store.record('project', partial, store.beginScan('project'), query)
    expect(result.sessions.map((row) => row.id)).toEqual(['created', 'held'])
    expect(result.issues).toEqual(partial.issues)
    expect(result.sessionIndex).toBeUndefined()
    const page = { limit: 1, fullScopes: [] }
    store.record('page', { ...complete, sessions: [held] }, store.beginScan('page'), page)
    const late = store.beginScan('page')
    const visible = store.record('page', partial, store.beginScan('page'), page)
    expect(visible.sessions).toEqual([created])
    expect(store.record('page', complete, late).sessions).toEqual([created])
    store.close()
    store = new SessionIndexStore(path)
    expect(store.read('project')).toEqual(result)
    expect(store.read('page')?.sessions).toEqual([created])
    const resurfaced = store.record(
      'page',
      { ...partial, sessions: [] },
      store.beginScan('page'),
      page
    )
    expect(resurfaced.sessions).toEqual([held])
    store.record('project', { ...complete, sessions: [created] }, store.beginScan('project'), query)
    expect(store.read('project')).toMatchObject({
      sessions: [created],
      issues: [],
      sessionIndex: { projectIndex: 2 }
    })
  } finally {
    store.close()
    await rm(directory, { recursive: true, force: true })
  }
})
