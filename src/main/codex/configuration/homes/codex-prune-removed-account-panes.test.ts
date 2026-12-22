import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  _internals,
  getCodexPaneAccount,
  hasRecordedManagedHostCodexPane,
  pruneCodexPaneAccountsForRemovedAccount,
  recordCodexPaneAccount
} from './codex-pane-account-registry'
import { inspectRecordedRetainedCodexPanes } from './codex-retained-pane-inspection'
import { listStaleCodexPanes } from './codex-stale-pane-accounts'

describe('codex removed-account pane pruning (#15756)', () => {
  let userDataDir = ''
  const originalUserDataPath = process.env.ORCA_USER_DATA_PATH

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'orca-codex-prune-'))
    process.env.ORCA_USER_DATA_PATH = userDataDir
    _internals.resetCache()
  })

  afterEach(() => {
    _internals.resetCache()
    if (originalUserDataPath === undefined) {
      delete process.env.ORCA_USER_DATA_PATH
    } else {
      process.env.ORCA_USER_DATA_PATH = originalUserDataPath
    }
    rmSync(userDataDir, { recursive: true, force: true })
  })

  const registryPath = (): string => join(userDataDir, 'codex-pane-accounts.json')

  it('prunes dead removed-account panes while preserving live stale panes and surviving accounts', async () => {
    recordCodexPaneAccount('dead-a', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })
    recordCodexPaneAccount('live-a', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })
    recordCodexPaneAccount('dead-b', {
      selectionKey: 'host',
      accountId: 'account-b',
      homeRoute: 'account-home'
    })

    // Daemon unreachable must never wipe potentially live pane attribution.
    await pruneCodexPaneAccountsForRemovedAccount('account-a', async () => null)
    expect(getCodexPaneAccount('dead-a')).toMatchObject({ accountId: 'account-a' })
    expect(getCodexPaneAccount('live-a')).toMatchObject({ accountId: 'account-a' })

    const queried: string[][] = []
    await pruneCodexPaneAccountsForRemovedAccount('account-a', async (ptyIds) => {
      queried.push([...ptyIds])
      return ['live-a']
    })

    expect(queried).toEqual([['dead-a', 'live-a']])
    expect(getCodexPaneAccount('dead-a')).toBeNull()
    expect(getCodexPaneAccount('live-a')).toMatchObject({ accountId: 'account-a' })
    expect(getCodexPaneAccount('dead-b')).toMatchObject({ accountId: 'account-b' })

    const persisted = JSON.parse(readFileSync(registryPath(), 'utf-8'))
    expect(persisted.panes).toEqual({
      'live-a': { selectionKey: 'host', accountId: 'account-a', homeRoute: 'account-home' },
      'dead-b': { selectionKey: 'host', accountId: 'account-b', homeRoute: 'account-home' }
    })

    expect(
      listStaleCodexPanes({
        ptyIds: ['live-a', 'dead-b'],
        settings: {
          activeCodexManagedAccountId: 'account-b',
          activeCodexManagedAccountIdsByRuntime: { host: 'account-b', wsl: {} }
        }
      })
    ).toEqual([{ ptyId: 'live-a', launchAccountId: 'account-a', activeAccountId: 'account-b' }])
  })

  it('ignores dangling removed-account bindings in retained-pane inspection and flags hasRemovedAccountPane', async () => {
    recordCodexPaneAccount('dangling-a', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })

    expect(hasRecordedManagedHostCodexPane(new Set(['account-b']))).toBe(false)
    expect(hasRecordedManagedHostCodexPane()).toBe(true)
    expect(await inspectRecordedRetainedCodexPanes(new Set(['account-b']))).toEqual({
      hasRetainedManagedHostPane: false,
      hasAnyRetainedCodexPane: false,
      hasRemovedAccountPane: true,
      unreadable: false
    })
    expect(await inspectRecordedRetainedCodexPanes()).toEqual({
      hasRetainedManagedHostPane: true,
      hasAnyRetainedCodexPane: true,
      hasRemovedAccountPane: false,
      unreadable: false
    })
    expect(await inspectRecordedRetainedCodexPanes(new Set(['account-a']))).toEqual({
      hasRetainedManagedHostPane: true,
      hasAnyRetainedCodexPane: true,
      hasRemovedAccountPane: false,
      unreadable: false
    })
  })

  it('leaves a corrupt non-authoritative registry untouched (STA-4823 D31)', async () => {
    const raw = '{"version":1,"panes":{"pty-1":{"selectionKey":"host","accountId":"account-a"}}}'
    writeFileSync(registryPath(), raw, 'utf-8')

    await pruneCodexPaneAccountsForRemovedAccount('account-a', async () => [])
    expect(readFileSync(registryPath(), 'utf-8')).toBe(raw)
    expect(await inspectRecordedRetainedCodexPanes(new Set(['account-b']))).toEqual({
      hasRetainedManagedHostPane: true,
      hasAnyRetainedCodexPane: true,
      hasRemovedAccountPane: false,
      unreadable: true
    })
  })

  it('preserves a concurrent recordCodexPaneAccount made during listLivePtyIds', async () => {
    recordCodexPaneAccount('reused-pty', {
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'account-home'
    })

    await pruneCodexPaneAccountsForRemovedAccount('account-a', async () => {
      // Simulate a fresh spawn replacing the record with a new object for the same ptyId and accountId mid-check.
      recordCodexPaneAccount('reused-pty', {
        selectionKey: 'host',
        accountId: 'account-a',
        homeRoute: 'shared-home'
      })
      return []
    })

    expect(getCodexPaneAccount('reused-pty')).toEqual({
      selectionKey: 'host',
      accountId: 'account-a',
      homeRoute: 'shared-home'
    })
  })
})
