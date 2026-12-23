import { describe, expect, it, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readCodaSessionTitle,
  renameCodaSessionForWorktree,
  sanitizeCodaTitle,
  startCodaSessionTitleWatcher,
  writeCodaSessionTitle
} from './session-title-bridge'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'

const previousCodaHome = process.env.CODA_HOME
let sessionsDir: string

function setupCodaHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'coda-bridge-'))
  sessionsDir = join(home, 'sessions')
  mkdirSync(sessionsDir, { recursive: true })
  process.env.CODA_HOME = home
  return home
}

function writeBridge(sessionId: string, title: string | null): void {
  writeFileSync(
    join(sessionsDir, `${sessionId}.json`),
    JSON.stringify({ id: sessionId, custom_title: title, messages: [] }),
    'utf-8'
  )
}

afterEach(() => {
  if (previousCodaHome === undefined) {
    delete process.env.CODA_HOME
  } else {
    process.env.CODA_HOME = previousCodaHome
  }
})

describe('sanitizeCodaTitle', () => {
  it('collapses whitespace and trims', () => {
    expect(sanitizeCodaTitle('  a   b  ')).toBe('a b')
  })

  it('caps the title length', () => {
    expect(sanitizeCodaTitle('x'.repeat(200)).length).toBe(120)
  })
})

describe('readCodaSessionTitle', () => {
  it('returns the custom title', async () => {
    setupCodaHome()
    writeBridge('s1', 'My title')
    expect(await readCodaSessionTitle('s1')).toBe('My title')
  })

  it('returns null for a missing file or empty title', async () => {
    setupCodaHome()
    expect(await readCodaSessionTitle('missing')).toBeNull()
    writeBridge('empty', '')
    expect(await readCodaSessionTitle('empty')).toBeNull()
  })
})

describe('writeCodaSessionTitle', () => {
  it('writes the bridge file', async () => {
    setupCodaHome()
    writeBridge('0123456789abcdef01', 'before')
    const result = await writeCodaSessionTitle('0123456789abcdef01', 'after')
    expect(result.ok).toBe(true)
    const record = JSON.parse(readFileSync(join(sessionsDir, '0123456789abcdef01.json'), 'utf-8'))
    expect(record.custom_title).toBe('after')
    expect(record.id).toBe('0123456789abcdef01')
  })

  it('rejects an empty title', async () => {
    setupCodaHome()
    expect((await writeCodaSessionTitle('s3', '   ')).ok).toBe(false)
  })
})

describe('renameCodaSessionForWorktree', () => {
  it('renames the live coda session of the worktree', async () => {
    setupCodaHome()
    writeBridge('fedcba9876543210', 'old')
    await renameCodaSessionForWorktree('wt-1', 'New name', [
      { agentType: 'coda', worktreeId: 'wt-1', providerSession: { id: 'fedcba9876543210' } },
      { agentType: 'claude', worktreeId: 'wt-1', providerSession: { id: 'other' } }
    ])
    expect(await readCodaSessionTitle('fedcba9876543210')).toBe('New name')
  })

  it('ignores other worktrees and agents', async () => {
    setupCodaHome()
    writeBridge('fedcba9876543210', 'old')
    await renameCodaSessionForWorktree('wt-2', 'New name', [
      { agentType: 'coda', worktreeId: 'wt-1', providerSession: { id: 'fedcba9876543210' } }
    ])
    expect(await readCodaSessionTitle('fedcba9876543210')).toBe('old')
  })
})

describe('startCodaSessionTitleWatcher', () => {
  it('applies a custom title change to the mapped worktree', async () => {
    const home = setupCodaHome()
    writeBridge('watched', null)
    const applied: { worktreeId: string; title: string }[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only agentType and worktreeId of a status row.
    const statusRow = {
      agentType: 'coda',
      worktreeId: 'wt-9'
    } satisfies Partial<AgentStatusIpcPayload> as AgentStatusIpcPayload
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge reads only displayName of the meta.
    const worktreeMeta = {
      displayName: 'Old',
      comment: ''
    } satisfies Partial<WorktreeMeta> as WorktreeMeta
    const watcher = startCodaSessionTitleWatcher({
      getProviderSessionSourceRowsForSessionId: (sessionId) =>
        sessionId === 'watched' ? [statusRow] : [],
      getWorktreeMeta: () => worktreeMeta,
      setWorktreeMeta: (target, meta) => {
        applied.push({ worktreeId: target.id, title: meta.displayName ?? '' })
      },
      notifyWorktreesChanged: () => {},
      logDir: join(home, 'logs')
    })
    try {
      writeBridge('watched', 'Fresh title')
      await vi.waitFor(() => {
        expect(applied).toEqual([{ worktreeId: 'wt-9', title: 'Fresh title' }])
      })
    } finally {
      watcher()
    }
  })
})
