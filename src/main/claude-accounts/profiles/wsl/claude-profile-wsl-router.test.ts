import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ClaudeAccountFolder from '../../sign-in/claude-account-folder'
import type { ClaudeProfileRouterSettings } from '../routing/claude-profile-router'
import { ClaudeWslProfileRouter } from './claude-profile-wsl-router'
import { wslClaudeProfile } from './claude-profile-wsl-paths'

const {
  getWslHomeAsync,
  readClaudeFolderLoginAsync,
  lstat,
  open,
  readFile,
  runWslGuestNodeHelper,
  ensureWslNativeFileLock
} = vi.hoisted(() => ({
  getWslHomeAsync: vi.fn(),
  readClaudeFolderLoginAsync: vi.fn(),
  lstat: vi.fn(),
  open: vi.fn(),
  readFile: vi.fn(),
  runWslGuestNodeHelper: vi.fn(),
  ensureWslNativeFileLock: vi.fn()
}))

vi.mock('node:fs/promises', () => ({
  lstat,
  open,
  readFile
}))

vi.mock('../../../wsl/discovery/distro-catalog', () => ({
  getWslHomeAsync,
  listRunningWslDistrosAsync: vi.fn(async () => [])
}))

vi.mock('../../../wsl/execution/wsl-guest-node-helper', () => ({
  runWslGuestNodeHelper
}))

vi.mock('../../../wsl/execution/wsl-native-file-lock', () => ({
  ensureWslNativeFileLock
}))

vi.mock('../../sign-in/claude-account-folder', async (importOriginal) => {
  const actual = await importOriginal<typeof ClaudeAccountFolder>()
  return {
    ...actual,
    readClaudeFolderLoginAsync
  }
})

const SAVED_ACCOUNT = {
  id: 'acct-1',
  email: 'alice@example.com',
  accountUuid: 'uuid-alice',
  organizationUuid: 'org-1',
  authMethod: 'subscription-oauth' as const,
  managedAuthPath: '/home/alice/.orca/claude-profiles/acct-1',
  managedAuthRuntime: 'wsl' as const,
  wslDistro: 'Ubuntu',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
}

type TestRouterSettings = Pick<
  ClaudeProfileRouterSettings,
  | 'claudeManagedAccounts'
  | 'activeClaudeManagedAccountId'
  | 'activeClaudeManagedAccountIdsByRuntime'
>

function makeRouter(settings: TestRouterSettings) {
  return new ClaudeWslProfileRouter({
    getSettings: () => ({
      ...settings,
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    dataRoot: '/tmp/orca-data'
  })
}

describe('ClaudeWslProfileRouter readingAccount attribution', () => {
  beforeEach(() => {
    getWslHomeAsync.mockReset().mockResolvedValue('\\\\wsl.localhost\\Ubuntu\\home\\alice')
    readClaudeFolderLoginAsync.mockReset()
    lstat.mockReset().mockResolvedValue({ isDirectory: () => true })
    open.mockReset()
    readFile
      .mockReset()
      .mockResolvedValue(wslClaudeProfile('/home/alice', 'Ubuntu', 'acct-1').profile.home)
    runWslGuestNodeHelper.mockReset().mockResolvedValue('')
    ensureWslNativeFileLock.mockReset().mockResolvedValue('/home/alice/.cache/orca/lock-bin')
  })

  it('stamps the saved account id when reusing a matching System default login', async () => {
    readClaudeFolderLoginAsync.mockImplementation(async (statePath: string) =>
      statePath.endsWith('\\home\\alice\\.claude.json')
        ? { email: 'alice@example.com', accountUuid: 'uuid-alice', organizationUuid: 'org-1' }
        : null
    )
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
    })

    const active = await router.preparation('Ubuntu')
    expect(active.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(active.readingAccount).toEqual({
      accountId: 'acct-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })

    const inactive = await router.accountUsagePreparation('Ubuntu', 'acct-1')
    expect(inactive.readingAccount).toEqual({
      accountId: 'acct-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
  })

  it('keeps System default readingAccount null when no saved account is selected', async () => {
    readClaudeFolderLoginAsync.mockResolvedValue({
      email: 'other@example.com',
      accountUuid: 'uuid-other',
      organizationUuid: 'org-2'
    })
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: null } }
    })

    const prep = await router.preparation('Ubuntu')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeUndefined()
    expect(prep.readingAccount).toEqual({
      accountId: null,
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
  })

  it('routes to the saved profile when guest System default is another login', async () => {
    readClaudeFolderLoginAsync.mockImplementation(async (statePath: string) =>
      statePath.endsWith('\\home\\alice\\.claude.json')
        ? { email: 'other@example.com', accountUuid: 'uuid-other', organizationUuid: 'org-2' }
        : null
    )
    const router = makeRouter({
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
    })

    const prep = await router.preparation('Ubuntu')
    expect(prep.envPatch.CLAUDE_CONFIG_DIR).toBeTruthy()
    expect(prep.readingAccount).toEqual({
      accountId: 'acct-1',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })
  })

  it('uses one bounded UNC marker read on completed launches and stages lock only when pending', async () => {
    const mockHandle = (text: string) => {
      const buf = Buffer.from(text, 'utf8')
      let sent = false
      return {
        stat: async () => ({ isFile: () => true, size: buf.length }),
        read: async (dst: Buffer, off: number) => {
          if (sent) {
            return { bytesRead: 0 }
          }
          sent = true
          buf.copy(dst, off)
          return { bytesRead: buf.length }
        },
        close: async () => {}
      }
    }
    readClaudeFolderLoginAsync.mockResolvedValue(null)
    const cfg = {
      claudeManagedAccounts: [SAVED_ACCOUNT],
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
    }
    // Completed launch on a cold helper cache: 1 UNC lstat+open only, zero lock staging.
    const completedText = JSON.stringify({ cleanupVersion: 1 })
    lstat.mockResolvedValue({
      isFile: () => true,
      isSymbolicLink: () => false,
      size: completedText.length
    })
    open.mockResolvedValue(mockHandle(completedText))
    const r1 = makeRouter(cfg)
    await r1.prepareLaunch('Ubuntu')
    await Promise.resolve()
    expect(lstat).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledTimes(1)
    expect(ensureWslNativeFileLock).not.toHaveBeenCalled()
    expect(runWslGuestNodeHelper).toHaveBeenCalledWith(
      expect.objectContaining({ helperArgs: ['/home/alice', 'Ubuntu', 'acct-1'] })
    )

    // Symlink or oversized marker never opens over UNC and falls back to pending staging.
    lstat
      .mockReset()
      .mockResolvedValue({ isFile: () => true, isSymbolicLink: () => true, size: 10 })
    open.mockReset()
    runWslGuestNodeHelper.mockReset().mockResolvedValue('')
    const r2 = makeRouter(cfg)
    await r2.prepareLaunch('Ubuntu')
    expect(open).not.toHaveBeenCalled()
    expect(ensureWslNativeFileLock).toHaveBeenCalledTimes(1)
    expect(runWslGuestNodeHelper).toHaveBeenCalledWith(
      expect.objectContaining({
        helperArgs: ['/home/alice', 'Ubuntu', 'acct-1', '/home/alice/.cache/orca/lock-bin']
      })
    )
  })

  it('coalesces concurrent stalled WSL marker reads under one 5s deadline with 0 dangling timers', async () => {
    vi.useFakeTimers()
    try {
      readClaudeFolderLoginAsync.mockResolvedValue(null)
      const cfg = {
        claudeManagedAccounts: [SAVED_ACCOUNT],
        activeClaudeManagedAccountId: null,
        activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { ubuntu: 'acct-1' } }
      }
      const [done, stOk] = [
        JSON.stringify({ cleanupVersion: 1 }),
        (size: number) => ({ isFile: () => true, isSymbolicLink: () => false, size })
      ]
      const mkH = (text: string, gate?: Promise<void>, onClose?: () => void) => {
        const buf = Buffer.from(text, 'utf8')
        let sent = false
        return {
          stat: async () => ({ isFile: () => true, size: buf.length }),
          read: async (dst: Buffer, off: number) => {
            await gate
            return sent
              ? { bytesRead: 0 }
              : ((sent = true), buf.copy(dst, off), { bytesRead: buf.length })
          },
          close: async () => onClose?.()
        }
      }
      lstat.mockResolvedValue(stOk(done.length))
      open.mockResolvedValue(mkH(done))
      await makeRouter(cfg).prepareLaunch('Ubuntu')
      expect(vi.getTimerCount()).toBe(0)
      for (const n of [10, 100]) {
        lstat.mockReset().mockResolvedValue(stOk(12))
        open.mockReset()
        runWslGuestNodeHelper.mockReset()
        ensureWslNativeFileLock.mockReset().mockResolvedValue('/home/alice/.cache/orca/lock-bin')
        let [closed, settled] = [0, false]
        const [rG, gG] = [Promise.withResolvers<void>(), Promise.withResolvers<string>()]
        open.mockImplementation(async () => mkH(done, rG.promise, () => (closed += 1)))
        runWslGuestNodeHelper.mockImplementation(() => gG.promise)
        const [r, t0] = [makeRouter(cfg), Date.now()]
        const all = Promise.all(Array.from({ length: n }, () => r.prepareLaunch('Ubuntu'))).then(
          () => (settled = true)
        )
        await vi.advanceTimersByTimeAsync(4_999)
        expect(settled).toBe(false)
        await (await vi.advanceTimersByTimeAsync(1), all)
        expect([Date.now() - t0, lstat.mock.calls.length, open.mock.calls.length, closed]).toEqual([
          5_000, 1, 1, 0
        ])
        expect([runWslGuestNodeHelper.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0])
        void (rG.resolve(), gG.resolve(''))
        await vi.runAllTimersAsync()
        expect(closed).toBe(1)
        lstat.mockReset().mockResolvedValue(stOk(done.length))
        open.mockReset().mockResolvedValue(mkH(done))
        ensureWslNativeFileLock.mockReset()
        runWslGuestNodeHelper.mockReset().mockResolvedValue('')
        await r.prepareLaunch('Ubuntu')
        expect([
          open.mock.calls.length,
          ensureWslNativeFileLock.mock.calls.length,
          vi.getTimerCount()
        ]).toEqual([1, 0, 0])
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
