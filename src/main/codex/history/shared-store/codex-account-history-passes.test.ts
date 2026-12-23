import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as stateDb from '../index/codex-state-db-off-main'
import {
  historyStoreIdentity,
  isSettledHistoryPassCurrent,
  resolveHistoryStoreState
} from './codex-history-store-state'
import { homedir } from 'node:os'
import {
  _internals,
  hasIncompleteHostCodexIndexHeal,
  requestHostCodexIndexHeal
} from './codex-account-history-index'
import { CodexAccountHistoryPasses } from './codex-account-history-passes'
import * as writerLocks from './codex-thread-writer-locks'

afterEach(() => {
  _internals.reset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('resumes a paused index heal when the next history pass is refused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-history-pass-'))
  const id = '0199a1b2-c3d4-7e5f-8a9b-000000000001'
  const marker = `rollout-2026-01-01T10-00-00-${id}.jsonl`
  const reading = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  const pending = (await resolveHistoryStoreState(join(homedir(), '.codex'))).indexPendingDir
  const lookup = vi
    .spyOn(stateDb, 'readCodexStateDbIndexedThreadsOffMain')
    .mockImplementation(async () => {
      reading.resolve()
      await resume.promise
      return { kind: 'ok', indexedIds: [id] }
    })
  try {
    await mkdir(pending, { recursive: true })
    await writeFile(join(pending, marker), '')
    const passes = new CodexAccountHistoryPasses({ sharedHomes: () => null, wslHomeCount: () => 0 })
    await passes.run(join(root, 'first'), false)
    await reading.promise
    const refusal = new Error('Login changed')
    const pass = passes.run(join(root, 'second'), false, {
      forLaunch: true,
      beforePass: async () => {
        resume.resolve()
        await vi.waitFor(() => expect(hasIncompleteHostCodexIndexHeal(pending)).toBe(true))
        expect(await readdir(pending)).toEqual([marker])
        throw refusal
      }
    })
    await expect(pass).rejects.toBe(refusal)
    await vi.waitFor(async () => expect(await readdir(pending)).toEqual([]))
  } finally {
    resume.resolve()
    lookup.mockRestore()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps local history private when the selected store changes during pre-pass checks', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-history-prepass-')))
  const first = join(root, 'first')
  const second = join(root, 'second')
  const alias = join(root, 'selected')
  const account = join(root, 'account')
  const transcript = join('sessions', 'local.jsonl')
  try {
    await Promise.all(
      [first, second, join(account, 'sessions')].map((path) => mkdir(path, { recursive: true }))
    )
    await writeFile(join(account, '.orca-managed-home'), 'account-1\n')
    await writeFile(join(account, transcript), 'private')
    await symlink(first, alias, 'junction')
    vi.stubEnv('CODEX_HOME', alias)
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    const passes = new CodexAccountHistoryPasses({
      sharedHomes: () => [account],
      wslHomeCount: () => 0
    })
    await expect(
      passes.run(account, true, {
        forLaunch: true,
        beforePass: async () => {
          await rm(alias)
          await symlink(second, alias, 'junction')
        }
      })
    ).rejects.toThrow('selected store')
    expect(await readFile(join(account, transcript), 'utf8')).toBe('private')
    expect(await readdir(first)).toEqual([])
    await passes.run(account, true, { forLaunch: true })
    expect(await readFile(join(second, transcript), 'utf8')).toBe('private')
    expect(await readdir(first)).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('immediately retries the new store after a retarget during lock acquisition', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-lock-retarget-')))
  const first = join(root, 'first')
  const second = join(root, 'second')
  const alias = join(root, 'selected')
  const account = join(root, 'account')
  try {
    await Promise.all([first, second, account].map((path) => mkdir(path)))
    await writeFile(join(account, '.orca-managed-home'), 'account-1\n')
    await symlink(first, alias, 'junction')
    vi.stubEnv('CODEX_HOME', alias)
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    const moveIdle = writerLocks.moveIdleThreadLockFolder
    vi.spyOn(writerLocks, 'moveIdleThreadLockFolder').mockImplementationOnce((home, store, move) =>
      moveIdle(home, store, async (hold) => {
        await rm(alias)
        await symlink(second, alias, 'junction')
        return move(hold)
      })
    )
    const passes = new CodexAccountHistoryPasses({
      sharedHomes: () => [account],
      wslHomeCount: () => 0
    })
    await expect(passes.run(account, true, { forLaunch: true })).rejects.toThrow('selected store')
    await passes.run(account, true, { forLaunch: true })
    expect(await realpath(join(account, 'sessions'))).toBe(join(second, 'sessions'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reconciles settled shared accounts when the selected home alias resolves to another store', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-history-retarget-')))
  const first = join(root, 'first')
  const second = join(root, 'second')
  const alias = join(root, 'selected')
  const account = join(root, 'account')
  try {
    await Promise.all([first, second, account].map((path) => mkdir(path)))
    await symlink(first, alias, 'junction')
    await mkdir(join(first, 'sessions'), { recursive: true })
    await writeFile(join(first, 'sessions', 'private-history'), 'original')
    if (process.platform === 'win32') {
      await writeFile(join(account, '.orca-managed-home'), 'account-1\n')
    }
    vi.stubEnv('CODEX_HOME', alias)
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    const passes = new CodexAccountHistoryPasses({
      sharedHomes: () => [account],
      wslHomeCount: () => 0
    })
    await passes.run(account, true, { forLaunch: true })
    expect(await passes.isPreparedForLaunch(account, true)).toBe(true)
    expect(await realpath(join(account, 'sessions'))).toBe(join(first, 'sessions'))
    await rm(alias)
    await symlink(second, alias, 'junction')
    expect(await passes.isPreparedForLaunch(account, true)).toBe(false)
    await passes.run(account, true, { forLaunch: true })
    expect(await passes.isPreparedForLaunch(account, true)).toBe(true)
    expect(await realpath(join(account, 'sessions'))).toBe(join(second, 'sessions'))
    expect(await realpath(join(account, 'thread-writer-locks'))).toBe(
      join(second, 'thread-writer-locks')
    )
    expect(await readFile(join(first, 'sessions', 'private-history'), 'utf8')).toBe('original')
    expect(await readdir(join(second, 'sessions'))).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('drains a paused store’s pending index repair after another store’s host pass becomes idle', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-history-deferred-heal-')))
  const store = join(root, 'first')
  const id = '0199a1b2-c3d4-7e5f-8a9b-000000000002'
  const marker = `rollout-2026-01-01T10-00-00-${id}.jsonl`
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vi.stubEnv('CODEX_HOME', join(root, 'second'))
  vi.stubEnv('ORCA_USER_DATA_PATH', root)
  const pending = (await resolveHistoryStoreState(store)).indexPendingDir
  const lookup = vi
    .spyOn(stateDb, 'readCodexStateDbIndexedThreadsOffMain')
    .mockImplementation(async (home) => {
      expect(home).toBe(store)
      return { kind: 'ok', indexedIds: [id] }
    })
  try {
    await mkdir(pending, { recursive: true })
    await writeFile(join(pending, marker), '')
    const passes = new CodexAccountHistoryPasses({ sharedHomes: () => null, wslHomeCount: () => 0 })
    const pass = passes.run(join(root, 'account'), false, {
      forLaunch: true,
      beforePass: async () => {
        started.resolve()
        await release.promise
      }
    })
    await started.promise
    requestHostCodexIndexHeal(pending, store, { isPaused: () => true, started: () => 1 })
    let paused = true
    const progress = { isPaused: () => paused, started: () => 1 }
    requestHostCodexIndexHeal(pending, store, progress)
    expect(hasIncompleteHostCodexIndexHeal(pending)).toBe(true)
    paused = false
    release.resolve()
    await pass
    await vi.waitFor(async () => expect(await readdir(pending)).toEqual([]))
    expect(lookup).toHaveBeenCalled()
    expect(hasIncompleteHostCodexIndexHeal(pending)).toBe(false)
  } finally {
    release.resolve()
    await rm(root, { recursive: true, force: true })
  }
})

it('reads the current settlement only after resolving the selected store', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-history-settlement-')))
  try {
    const first = join(root, 'first')
    const second = join(root, 'second')
    await Promise.all([first, second].map((home) => mkdir(home)))
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    let settled = historyStoreIdentity(first)
    const readiness = isSettledHistoryPassCurrent(join(root, 'account'), first, true, () => settled)
    settled = historyStoreIdentity(second)
    expect(await readiness).toBe(false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('preserves byte-distinct Unicode store identities on Linux', () => {
  expect(historyStoreIdentity('/home/café', 'linux')).not.toBe(
    historyStoreIdentity('/home/café', 'linux')
  )
  expect(historyStoreIdentity('/home/café', 'darwin')).toBe(
    historyStoreIdentity('/home/café', 'darwin')
  )
})

it('never acknowledges successor-store markers through a legacy default pending directory', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-history-legacy-pending-')))
  const first = join(root, 'first')
  const second = join(root, 'second')
  const fallback = join(root, '.codex')
  const legacy = join(root, 'data', 'codex-account-history', 'index-pending')
  const marker = 'rollout-2026-01-01T10-00-00-0199a1b2-c3d4-7e5f-8a9b-000000000003.jsonl'
  try {
    vi.stubEnv('HOME', root)
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'data'))
    await Promise.all([first, second].map((home) => mkdir(home)))
    await mkdir(legacy, { recursive: true })
    await symlink(first, fallback, 'junction')
    const targetA = await resolveHistoryStoreState(fallback)
    await rm(fallback)
    await symlink(second, fallback, 'junction')
    const targetB = await resolveHistoryStoreState(fallback)
    expect(targetA.indexPendingDir).not.toBe(targetB.indexPendingDir)
    await mkdir(targetB.indexPendingDir, { recursive: true })
    await writeFile(join(targetB.indexPendingDir, marker), '')
    const destinations: string[] = []
    vi.spyOn(stateDb, 'readCodexStateDbIndexedThreadsOffMain').mockImplementation(async (home) => {
      destinations.push(home)
      return { kind: 'ok', indexedIds: ['0199a1b2-c3d4-7e5f-8a9b-000000000003'] }
    })
    await writeFile(join(legacy, marker), '')
    let paused = true
    const progress = { isPaused: () => paused, started: () => 1 }
    requestHostCodexIndexHeal(legacy, targetA.storeHome, progress)
    paused = false
    requestHostCodexIndexHeal(targetB.indexPendingDir, targetB.storeHome, progress)
    await _internals.waitForHeals()
    expect(await readdir(targetB.indexPendingDir)).toEqual([])
    expect(hasIncompleteHostCodexIndexHeal(legacy)).toBe(true)
    expect(await readdir(legacy)).toEqual([marker])
    await rm(fallback)
    await mkdir(fallback)
    const directDefault = await resolveHistoryStoreState(fallback)
    expect(directDefault.indexPendingDir).not.toBe(legacy)
    requestHostCodexIndexHeal(legacy, directDefault.storeHome, progress)
    await _internals.waitForHeals()
    expect(destinations).toEqual([targetB.storeHome])
    expect(hasIncompleteHostCodexIndexHeal(legacy)).toBe(true)
    expect(await readdir(legacy)).toEqual([marker])
    await mkdir(join(fallback, 'archived_sessions'))
    await writeFile(join(fallback, 'archived_sessions', marker), 'original')
    requestHostCodexIndexHeal(directDefault.indexPendingDir, directDefault.storeHome, progress)
    await _internals.waitForHeals()
    expect(destinations).toEqual([targetB.storeHome, directDefault.storeHome])
    expect(await readdir(legacy)).toEqual([marker])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('refuses fresh shared launches while the previous store is busy after an alias retarget', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-history-busy-switch-')))
  const first = join(root, 'first')
  const second = join(root, 'second')
  const alias = join(root, 'selected')
  const account = join(root, 'account')
  let held: Awaited<ReturnType<typeof writerLocks.startCodexThreadLockProbe>> = null
  try {
    await Promise.all([first, second, account].map((path) => mkdir(path)))
    await symlink(first, alias, 'junction')
    if (process.platform === 'win32') {
      await writeFile(join(account, '.orca-managed-home'), 'account-1\n')
    }
    vi.stubEnv('CODEX_HOME', alias)
    vi.stubEnv('ORCA_USER_DATA_PATH', root)
    const passes = new CodexAccountHistoryPasses({
      sharedHomes: () => [account],
      wslHomeCount: () => 0
    })
    await passes.run(account, true, { forLaunch: true })
    held = await writerLocks.startCodexThreadLockProbe([join(first, 'thread-writer-locks')], true)
    expect(held?.answer).toBe('ready')
    await rm(alias)
    await symlink(second, alias, 'junction')
    await expect(passes.run(account, true, { forLaunch: true })).rejects.toThrow('selected store')
    expect(await realpath(join(account, 'sessions'))).toBe(join(first, 'sessions'))
    expect(await passes.isPreparedForLaunch(account, true)).toBe(false)
    await expect(passes.run(account, true, { forLaunch: true })).rejects.toThrow('selected store')
  } finally {
    if (held?.answer === 'ready') {
      await held.release()
    }
    await rm(root, { recursive: true, force: true })
  }
})
