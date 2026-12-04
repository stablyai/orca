import { describe, expect, it, afterEach } from 'vitest'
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
  it('returns the custom title', () => {
    setupCodaHome()
    writeBridge('s1', 'My title')
    expect(readCodaSessionTitle('s1')).toBe('My title')
  })

  it('returns null for a missing file or empty title', () => {
    setupCodaHome()
    expect(readCodaSessionTitle('missing')).toBeNull()
    writeBridge('empty', '')
    expect(readCodaSessionTitle('empty')).toBeNull()
  })
})

describe('writeCodaSessionTitle', () => {
  it('writes the bridge file', () => {
    setupCodaHome()
    writeBridge('s2', 'before')
    const result = writeCodaSessionTitle('s2', 'after')
    expect(result.ok).toBe(true)
    const record = JSON.parse(readFileSync(join(sessionsDir, 's2.json'), 'utf-8'))
    expect(record.custom_title).toBe('after')
    expect(record.id).toBe('s2')
  })

  it('rejects an empty title', () => {
    setupCodaHome()
    expect(writeCodaSessionTitle('s3', '   ').ok).toBe(false)
  })
})

describe('renameCodaSessionForWorktree', () => {
  it('renames the live coda session of the worktree', () => {
    setupCodaHome()
    writeBridge('live', 'old')
    renameCodaSessionForWorktree('wt-1', 'New name', [
      { agentType: 'coda', worktreeId: 'wt-1', providerSession: { id: 'live' } },
      { agentType: 'claude', worktreeId: 'wt-1', providerSession: { id: 'other' } }
    ])
    expect(readCodaSessionTitle('live')).toBe('New name')
  })

  it('ignores other worktrees and agents', () => {
    setupCodaHome()
    writeBridge('live', 'old')
    renameCodaSessionForWorktree('wt-2', 'New name', [
      { agentType: 'coda', worktreeId: 'wt-1', providerSession: { id: 'live' } }
    ])
    expect(readCodaSessionTitle('live')).toBe('old')
  })
})

describe('startCodaSessionTitleWatcher', () => {
  it('applies a custom title change to the mapped worktree', async () => {
    const home = setupCodaHome()
    writeBridge('watched', null)
    const applied: { worktreeId: string; title: string }[] = []
    const watcher = startCodaSessionTitleWatcher({
      getProviderSessionSourceRowsForSessionId: (sessionId) =>
        sessionId === 'watched' ? [{ agentType: 'coda', worktreeId: 'wt-9' } as never] : [],
      getWorktreeMeta: () => ({ displayName: 'Old', comment: '' }) as never,
      setWorktreeMeta: (target, meta) => {
        applied.push({ worktreeId: target.id, title: meta.displayName ?? '' })
      },
      notifyWorktreesChanged: () => {},
      logDir: join(home, 'logs')
    })
    try {
      writeBridge('watched', 'Fresh title')
      // The watcher callback is async on some platforms; poll briefly.
      for (let attempt = 0; attempt < 50 && applied.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      expect(applied).toEqual([{ worktreeId: 'wt-9', title: 'Fresh title' }])
    } finally {
      watcher.stop()
    }
  })
})
