import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  checkpointTerminalPaneAccounts,
  flushTerminalPaneAccounts,
  forgetTerminalPaneAccount,
  peekTerminalPaneAccount,
  recordTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from './terminal-pane-account-registry'
import {
  createPersistedPaneAccountOps,
  matchTerminalPaneAccount
} from './terminal-pane-account-match'
import { appendBatch } from './terminal-pane-account-storage'
import type * as Storage from './terminal-pane-account-storage'
import {
  isTerminalOutcomeHandled,
  trackTerminalOutcome,
  type TerminalOutcomeEntry
} from '../recovery/terminal-outcome-tracking'

let tempDir: string | null = null

vi.mock('../../../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => tempDir ?? tmpdir()
}))

vi.mock('./terminal-pane-account-storage', async (importOriginal) => {
  const actual = await importOriginal<typeof Storage>()
  return { ...actual, appendBatch: vi.fn(actual.appendBatch) }
})

const realAppendBatch = vi.mocked(appendBatch).getMockImplementation()!

afterEach(() => {
  vi.mocked(appendBatch).mockImplementation(realAppendBatch)
  resetTerminalPaneAccountRegistryForTests()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

describe('terminal pane account registry and replay dedupe (D5)', () => {
  it('persists account identity across restart, preserves null vs unknown, and rejects reused PTY or foreign invocation', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-d5-pane-'))
    recordTerminalPaneAccount('pty-1', {
      provider: 'claude',
      paneKey: 'pane-a',
      incarnationId: 'inc-1',
      launchTokenHash: 'hash-1',
      accountId: null,
      sessionId: 'sess-1'
    })
    recordTerminalPaneAccount('pty-2', {
      provider: 'antigravity',
      paneKey: 'pane-b',
      incarnationId: 'inc-2',
      accountId: 'acct-agy-a'
    })

    // Flush async persistence and simulate app restart by clearing in-memory cache and warming from disk.
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
    await warmTerminalPaneAccounts()

    const record = peekTerminalPaneAccount('pty-1')
    const identity = {
      provider: 'claude' as const,
      paneKey: 'pane-a',
      incarnationId: 'inc-1',
      launchTokenHash: 'hash-1',
      sessionId: 'sess-1'
    }
    expect(matchTerminalPaneAccount(record, identity)).toEqual({ matched: true, accountId: null })
    expect(
      matchTerminalPaneAccount(peekTerminalPaneAccount('pty-2'), {
        provider: 'antigravity',
        paneKey: 'pane-b',
        incarnationId: 'inc-2'
      })
    ).toEqual({ matched: true, accountId: 'acct-agy-a' })
    expect(matchTerminalPaneAccount(record, { ...identity, provider: 'codex' })).toEqual({
      matched: false,
      hasRecord: false
    })
    for (const mismatch of [
      { incarnationId: 'inc-reused' },
      { launchTokenHash: 'hash-foreign' },
      { incarnationId: 'inc-reused', sessionId: 'sess-foreign' },
      { launchTokenHash: 'hash-foreign', sessionId: 'sess-foreign' }
    ]) {
      expect(matchTerminalPaneAccount(record, { ...identity, ...mismatch })).toEqual({
        matched: false,
        hasRecord: true
      })
    }
    expect(matchTerminalPaneAccount(record, { ...identity, sessionId: 'sess-next' })).toEqual({
      matched: false,
      hasRecord: true,
      sameTerminal: { accountId: null }
    })

    // Teardown clears persisted record.
    forgetTerminalPaneAccount('pty-1')
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
    await warmTerminalPaneAccounts()
    expect(peekTerminalPaneAccount('pty-1')).toBeNull()
  })

  it('recovers legacy bindings and later changes across an interrupted append', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-pane-upgrade-'))
    const path = join(tempDir, 'terminal-pane-accounts.json')
    const old = { provider: 'codex', paneKey: 'a', incarnationId: 'one', accountId: null }
    writeFileSync(path, JSON.stringify({ version: 1, panes: { old, exited: old } }))
    forgetTerminalPaneAccount('exited')
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
    appendFileSync(join(tempDir, 'terminal-pane-accounts.jsonl'), '\n[["old",nu')
    recordTerminalPaneAccount('new', {
      provider: 'codex',
      paneKey: 'b',
      incarnationId: 'two',
      accountId: 'managed'
    })
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
    await warmTerminalPaneAccounts()
    expect(peekTerminalPaneAccount('old')).toEqual(old)
    expect(peekTerminalPaneAccount('exited')).toBeNull()
    expect(peekTerminalPaneAccount('new')?.accountId).toBe('managed')
  })

  it('leaves a readable v1 checkpoint and ignores stale journal rows after rollback', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-pane-rollback-'))
    const path = join(tempDir, 'terminal-pane-accounts.json')
    const journal = join(tempDir, 'terminal-pane-accounts.jsonl')
    const row = { provider: 'codex' as const, paneKey: 'a', incarnationId: 'one', accountId: null }
    writeFileSync(path, JSON.stringify({ version: 1, panes: { old: row } }))
    recordTerminalPaneAccount('new', row)
    await flushTerminalPaneAccounts()
    expect(JSON.parse(readFileSync(path, 'utf8')).panes).toEqual({ old: row })
    await checkpointTerminalPaneAccounts()
    expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({
      version: 1,
      panes: { old: row, new: row }
    })
    forgetTerminalPaneAccount('new')
    await flushTerminalPaneAccounts()
    const stale = readFileSync(journal)
    await checkpointTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
    writeFileSync(journal, stale)
    writeFileSync(path, JSON.stringify({ version: 1, panes: { new: row } }))
    await warmTerminalPaneAccounts()
    expect(peekTerminalPaneAccount('new')).toEqual(row)
    expect(peekTerminalPaneAccount('old')).toBeNull()
  })

  it('persists a forget after an append that committed its bytes but reported failure', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-pane-eio-'))
    // Fail the flush and its retry so the bind stays out of the cache.
    vi.mocked(appendBatch).mockImplementation(async (...args) => {
      await realAppendBatch(...args)
      throw Object.assign(new Error('close failed'), { code: 'EIO' })
    })
    const row = { provider: 'codex' as const, paneKey: 'a', incarnationId: 'one', accountId: null }
    recordTerminalPaneAccount('p', row)
    await flushTerminalPaneAccounts()
    vi.mocked(appendBatch).mockImplementation(realAppendBatch)
    forgetTerminalPaneAccount('p')
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
    await warmTerminalPaneAccounts()
    expect(peekTerminalPaneAccount('p')).toBeNull()
  })

  it('dedupes replay/live overlap by original turnEndedAt and allows retry when pane was unhydrated', () => {
    const outcomes = new Map<string, TerminalOutcomeEntry>()
    const settled = new Set<string>()
    const replayedRow = {
      stateStartedAt: 2_000,
      mainAgent: { stateStartedAt: 1_000 }
    }
    trackTerminalOutcome(
      outcomes,
      settled,
      'pane-a',
      replayedRow,
      (entry) => {
        entry.resolvedAccount = true
        return Promise.resolve({ outcome: 'unmoved' })
      },
      true
    )
    // Live overlap with newer wrapper stateStartedAt but same original mainAgent.stateStartedAt is deduped.
    expect(
      isTerminalOutcomeHandled(outcomes.get('pane-a'), {
        stateStartedAt: 2_500,
        mainAgent: { stateStartedAt: 1_000 }
      })
    ).toBe(true)
    // A newer turn is not deduped.
    expect(
      isTerminalOutcomeHandled(outcomes.get('pane-a'), {
        stateStartedAt: 3_000,
        mainAgent: { stateStartedAt: 3_000 }
      })
    ).toBe(false)
    // When early startup returned before PTY hydration, marking unhydrated allows one post-hydration retry.
    outcomes.get('pane-a')!.unhydrated = true
    expect(isTerminalOutcomeHandled(outcomes.get('pane-a'), replayedRow)).toBe(false)
  })

  it('matches moved panes by leaf UUID for pre-upgrade records while still refusing different processes or leaves', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'orca-pane-move-'))
    const leaf = '65d25c4b-e211-4572-ba1d-58df10dbb08f'
    const otherLeaf = '99999999-e211-4572-ba1d-58df10dbb08f'
    const oldPane = `08246227-92a4-4d56-9b8c-64bde6f3a2cb:${leaf}`
    const newPane = `595d32b9-687a-47b7-b8ef-c0372075dea2:${leaf}`
    const otherPane = `595d32b9-687a-47b7-b8ef-c0372075dea2:${otherLeaf}`

    // Pre-fix v1 snapshot on disk with the original tab ID before the pane was dragged.
    writeFileSync(
      join(tempDir, 'terminal-pane-accounts.json'),
      JSON.stringify({
        version: 1,
        panes: {
          'pty-codex': {
            provider: 'codex',
            paneKey: oldPane,
            incarnationId: 'inc-codex',
            launchTokenHash: 'tok-codex',
            accountId: 'acct-codex-a',
            sessionId: 'sess-codex'
          },
          'pty-claude': {
            provider: 'claude',
            paneKey: oldPane,
            incarnationId: 'inc-claude',
            launchTokenHash: 'tok-claude',
            accountId: 'acct-claude-a',
            sessionId: 'sess-claude'
          },
          'pty-agy': {
            provider: 'antigravity',
            paneKey: oldPane,
            incarnationId: 'inc-agy',
            launchTokenHash: 'tok-agy',
            accountId: 'acct-agy-a',
            sessionId: 'sess-agy'
          }
        }
      })
    )
    await warmTerminalPaneAccounts()

    const cases = [
      ['codex', 'pty-codex', 'inc-codex', 'tok-codex', 'acct-codex-a', 'sess-codex'],
      ['claude', 'pty-claude', 'inc-claude', 'tok-claude', 'acct-claude-a', 'sess-claude'],
      ['antigravity', 'pty-agy', 'inc-agy', 'tok-agy', 'acct-agy-a', 'sess-agy']
    ] as const

    for (const [provider, ptyId, incarnationId, launchTokenHash, accountId, sessionId] of cases) {
      const record = peekTerminalPaneAccount(ptyId)
      const movedIdentity = {
        provider,
        paneKey: newPane,
        incarnationId,
        launchTokenHash,
        sessionId
      }
      expect(matchTerminalPaneAccount(record, movedIdentity)).toEqual({
        matched: true,
        accountId
      })
      for (const bad of [
        { paneKey: otherPane },
        { paneKey: 'legacy-other' },
        { incarnationId: 'inc-other' },
        { incarnationId: null },
        { launchTokenHash: 'tok-other' }
      ]) {
        expect(matchTerminalPaneAccount(record, { ...movedIdentity, ...bad })).toEqual({
          matched: false,
          hasRecord: true
        })
      }
      expect(
        matchTerminalPaneAccount(record, { ...movedIdentity, sessionId: 'sess-other' })
      ).toEqual({ matched: false, hasRecord: true, sameTerminal: { accountId } })
    }

    // note() after a tab move preserves existing launchTokenHash when hooks have no hydrated hash.
    const ptys = new Map([['pty-claude', { incarnationId: 'inc-claude' }]])
    const ops = createPersistedPaneAccountOps(ptys, () => ({ paneKey: newPane }), {
      getHydratedLaunchTokenHashForPaneKey: () => undefined
    })
    ops.note('claude', 'pty-claude', 'acct-claude-b', 'sess-claude')
    expect(peekTerminalPaneAccount('pty-claude')).toMatchObject({
      paneKey: newPane,
      accountId: 'acct-claude-b',
      launchTokenHash: 'tok-claude'
    })
  })
})
