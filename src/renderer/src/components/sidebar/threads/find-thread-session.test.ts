import { afterEach, expect, it, vi } from 'vitest'
import type { AiVaultListResult, AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { findThreadSession } from './find-thread-session'
import { prepareMissingThreadRemoval } from './missing-thread-removal'
import type { SavedThread } from './thread-record'

const row: SavedThread = {
  key: '["local","w","terminal","codex","session"]',
  host: 'local',
  workspace: 'w',
  agent: 'codex',
  provider: 'session',
  pane: 'pane',
  chat: null,
  title: 'Question',
  at: 200,
  turn: 100
}

afterEach(() => vi.unstubAllGlobals())

function lookup(full: Partial<AiVaultListResult> | Error, consent = true, target = row) {
  const empty = { sessions: [], issues: [], scannedAt: '2026-01-01T00:00:00Z' }
  vi.stubGlobal('window', {
    api: {
      aiVault: {
        listSessions: async ({ unlimited }: { unlimited?: boolean }) => {
          if (unlimited && full instanceof Error) {
            throw full
          }
          return unlimited ? { ...empty, ...full } : empty
        }
      }
    }
  })
  return findThreadSession(
    target,
    'codex',
    'session',
    '/example',
    false,
    new AbortController().signal,
    () => false,
    async () => consent
  )
}

it('distinguishes an approved full miss from a cancelled or incomplete lookup', async () => {
  expect(await lookup({})).toBe('not-found')
  await expect(lookup(new Error('scan failed'))).rejects.toThrow('scan failed')
  expect(await lookup({}, false)).toBeNull()
  expect(await lookup({}, true, { ...row, host: 'runtime:example' })).toBeUndefined()
  expect(await lookup({ cancelled: true })).toBeNull()
  expect(await lookup({ unchanged: true })).toBeUndefined()
  expect(await lookup({ wslReaderPreparing: true })).toBeUndefined()
  expect(await lookup({ hiddenRowCount: 1 })).toBeUndefined()
  expect(
    await lookup({ issues: [{ kind: 'host', path: '/', agent: 'codex', message: 'offline' }] })
  ).toBeUndefined()
})

it('keeps exact, empty, duplicate and conflicting sessions out of the missing path', async () => {
  const session = {
    id: 'one',
    executionHostId: 'local',
    sessionId: 'session',
    agent: 'codex',
    title: 'Test',
    filePath: '/example/session',
    modifiedAt: '',
    createdAt: null,
    updatedAt: null,
    cwd: null,
    branch: null,
    model: null,
    codexHome: null,
    previewMessages: [],
    totalTokens: 0,
    messageCount: 1,
    queuedMessageCount: 0,
    subagentTranscriptCount: 0,
    resumeCommand: ''
  } satisfies AiVaultSession
  const paged = {
    sessions: [{ ...session, sessionId: 'other' }],
    hiddenRowCount: 1,
    foldedCodexPageCount: 1
  }
  expect(await lookup(paged)).toBe('not-found')
  expect(await lookup({ ...paged, hiddenRowCount: 2 })).toBeUndefined()
  expect(await lookup({ sessions: [session] })).toMatchObject({ id: 'one', messageCount: 1 })
  expect(await lookup({ sessions: [{ ...session, messageCount: 0 }] })).toMatchObject({
    messageCount: 0
  })
  expect(await lookup({ sessions: [session, { ...session, id: 'another' }] })).toBeUndefined()
  expect(
    await lookup({
      sessions: [{ ...session, structuredSession: { sessionId: 'chat', workspaceId: 'other' } }]
    })
  ).toBeUndefined()
})

it('only removes the original closed row after confirmation, even when its pane or key is reused', async () => {
  const key = `history:${row.key}`
  const rows = new Map([[key, row]])
  const openRecords = new Map<string, SavedThread>()
  let reopened = false
  const history = {
    ready: true,
    canEdit: () => true,
    reopened: () => reopened,
    closed: { records: rows },
    openRecords,
    replace: async (record: SavedThread, marker: SavedThread | null) => {
      if (!marker) {
        rows.delete(`history:${record.key}`)
      }
    }
  }
  const prepare = () => prepareMissingThreadRemoval(row, () => history)
  const remove = prepare()!
  expect(await remove(async () => false)).toBe('cancelled')
  expect(rows.size).toBe(1)
  openRecords.set('pane', { ...row, provider: 'other' })
  expect(prepare()).toBeUndefined()
  expect(await remove(async () => true)).toBe('changed')
  openRecords.clear()
  expect(
    await remove(async () => {
      reopened = true
      return true
    })
  ).toBe('changed')
  expect(prepare()).toBeUndefined()
  reopened = false
  rows.set(key, {
    ...row,
    pendingClose: { kind: 'terminal', pane: 'pane', handle: 'h', ptyId: 'p' }
  })
  expect(prepare()).toBeUndefined()
  rows.set(key, row)
  expect(
    await remove(async () => {
      rows.set(key, { ...row, turn: 300 })
      return true
    })
  ).toBe('changed')
  expect(rows.get(key)?.turn).toBe(300)
  rows.set(key, row)
  expect(await prepare()!(async () => true)).toBe('removed')
  expect(rows.size).toBe(0)
})
