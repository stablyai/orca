import type { IpcMainInvokeEvent } from 'electron'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  listClaudeProfileHistoryHomesAsync,
  listClaudeProfileHomes,
  listClaudeProfileHomesAsync
} from './claude-profile-homes'
import { inspectClaudeProfileRemoval, removeClaudeProfileFolder } from './claude-profile-removal'
import { ClaudeProfileSurfaceError } from './claude-profile-report'
import { assertWslDistroCanRemoveAccount } from '../runtime-auth-service'
import type { ClaudeAccountService } from '../service'
import { registerClaudeAccountIpcHandlers } from '../../ipc/accounts/claude-accounts'
import type { IpcHandleListener } from '../../ipc/lazy-ipc-handle-group'
import {
  parseWslClaudeRemovalInspection,
  WSL_INSPECT_CLAUDE_REMOVAL_SCRIPT,
  WSL_REMOVE_CLAUDE_ACCOUNT_SCRIPT
} from './wsl/claude-profile-wsl-removal'

vi.mock('../../macos-keychain/generic-password', () => ({
  execSecurityCommand: vi.fn(async () => '')
}))

const roots: string[] = []
afterEach(() => {
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

function setupRoot() {
  const root = mkdtempSync(join(tmpdir(), 'claude-profile-removal-'))
  roots.push(root)
  const dataRoot = join(root, 'data')
  const userHome = join(root, 'user')
  const defaultHome = join(userHome, '.claude')
  mkdirSync(join(defaultHome, 'projects'), { recursive: true })
  mkdirSync(join(defaultHome, 'transcripts'), { recursive: true })
  writeFileSync(join(defaultHome, 'projects', 'shared.jsonl'), 'shared-project-bytes')
  writeFileSync(join(defaultHome, 'transcripts', 'shared.jsonl'), 'shared-transcript-bytes')
  writeFileSync(join(defaultHome, 'history.jsonl'), 'shared-history\n')
  return { root, dataRoot, userHome, defaultHome }
}

function createProfile(dataRoot: string, accountId: string) {
  const folder = join(dataRoot, 'claude-profiles', accountId)
  const home = join(folder, 'home')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(folder, 'profile.json'), JSON.stringify({ version: 1, accountId }))
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({ oauthAccount: { emailAddress: 'a@test' } })
  )
  writeFileSync(join(home, '.credentials.json'), '{"token":"secret"}')
  writeFileSync(join(home, 'settings.json'), '{"theme":"dark"}')
  mkdirSync(join(home, 'sessions'), { recursive: true })
  writeFileSync(join(home, 'sessions', 'live.json'), '{"pid":1}')
  return { folder, home }
}

const linkType = process.platform === 'win32' ? 'junction' : 'dir'

describe('claude profile removal and inspection', () => {
  it('keeps owned history byte-identical in keep mode while stripping credentials and shared links', async () => {
    const { dataRoot, userHome, defaultHome } = setupRoot()
    const { folder, home } = createProfile(dataRoot, 'acct-keep')
    mkdirSync(join(home, 'projects', 'p1'), { recursive: true })
    mkdirSync(join(home, 'projects.orca-profile-merge'), { recursive: true })
    writeFileSync(join(home, 'projects', 'p1', 'chat.jsonl'), '1234567890')
    writeFileSync(join(home, 'projects.orca-profile-merge', 'conflict.jsonl'), '12345')
    writeFileSync(join(home, 'history.jsonl'), '1234')
    symlinkSync(join(defaultHome, 'transcripts'), join(home, 'transcripts'), linkType)

    const measured = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-keep',
      userHome
    })
    expect(measured).toEqual({
      status: 'measured',
      ownHistoryBytes: 19,
      ownHistoryFileCount: 3,
      profileHomePath: home
    })
    expect(listClaudeProfileHomes(dataRoot)).toContain(home)

    await removeClaudeProfileFolder({
      dataRoot,
      accountId: 'acct-keep',
      userHome,
      deleteHistory: false
    })

    expect(existsSync(join(folder, 'profile.json'))).toBe(false)
    expect(existsSync(join(home, '.claude.json'))).toBe(false)
    expect(existsSync(join(home, '.credentials.json'))).toBe(false)
    expect(existsSync(join(home, 'settings.json'))).toBe(false)
    expect(existsSync(join(home, 'sessions'))).toBe(false)
    expect(existsSync(join(home, 'transcripts'))).toBe(false)
    expect(readFileSync(join(defaultHome, 'transcripts', 'shared.jsonl'), 'utf8')).toBe(
      'shared-transcript-bytes'
    )
    expect(readFileSync(join(home, 'projects', 'p1', 'chat.jsonl'), 'utf8')).toBe('1234567890')
    expect(readFileSync(join(home, 'projects.orca-profile-merge', 'conflict.jsonl'), 'utf8')).toBe(
      '12345'
    )
    expect(readFileSync(join(home, 'history.jsonl'), 'utf8')).toBe('1234')
    expect(listClaudeProfileHomes(dataRoot)).not.toContain(home)
    expect(listClaudeProfileHomes(dataRoot, { includeRetained: true })).toContain(home)
  })

  it('excludes hardlinked history.jsonl and removes empty husks when all history is shared', async () => {
    const { dataRoot, userHome, defaultHome } = setupRoot()
    const { folder, home } = createProfile(dataRoot, 'acct-shared')
    symlinkSync(join(defaultHome, 'projects'), join(home, 'projects'), linkType)
    linkSync(join(defaultHome, 'history.jsonl'), join(home, 'history.jsonl'))

    const measured = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-shared',
      userHome
    })
    expect(measured).toEqual({
      status: 'measured',
      ownHistoryBytes: 0,
      ownHistoryFileCount: 0,
      profileHomePath: home
    })

    await removeClaudeProfileFolder({
      dataRoot,
      accountId: 'acct-shared',
      userHome,
      deleteHistory: false
    })
    expect(existsSync(folder)).toBe(false)
    expect(readFileSync(join(defaultHome, 'projects', 'shared.jsonl'), 'utf8')).toBe(
      'shared-project-bytes'
    )
    expect(readFileSync(join(defaultHome, 'history.jsonl'), 'utf8')).toBe('shared-history\n')
  })

  it('deleteHistory removes owned history without following forward links or deleting reverse-shared targets', async () => {
    const { dataRoot, userHome, defaultHome } = setupRoot()
    const { folder: f1, home: h1 } = createProfile(dataRoot, 'acct-del')
    mkdirSync(join(h1, 'projects'), { recursive: true })
    writeFileSync(join(h1, 'projects', 'mine.jsonl'), 'abcdef')
    symlinkSync(join(defaultHome, 'transcripts'), join(h1, 'transcripts'), linkType)

    await removeClaudeProfileFolder({
      dataRoot,
      accountId: 'acct-del',
      userHome,
      deleteHistory: true
    })
    expect(existsSync(f1)).toBe(false)
    expect(readFileSync(join(defaultHome, 'transcripts', 'shared.jsonl'), 'utf8')).toBe(
      'shared-transcript-bytes'
    )

    // Reverse share: another account's projects symlink points into acct-owner's real projects.
    const { home: ownerHome } = createProfile(dataRoot, 'acct-owner')
    const { home: peerHome } = createProfile(dataRoot, 'acct-peer')
    mkdirSync(join(ownerHome, 'projects'), { recursive: true })
    writeFileSync(join(ownerHome, 'projects', 'shared-by-peer.jsonl'), 'keep-me')
    symlinkSync(join(ownerHome, 'projects'), join(peerHome, 'projects'), linkType)

    const inspection = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-owner',
      userHome
    })
    expect(inspection).toEqual({
      status: 'measured',
      ownHistoryBytes: 0,
      ownHistoryFileCount: 0,
      profileHomePath: ownerHome
    })

    await removeClaudeProfileFolder({
      dataRoot,
      accountId: 'acct-owner',
      userHome,
      deleteHistory: true
    })
    expect(existsSync(join(ownerHome, '.credentials.json'))).toBe(false)
    expect(readFileSync(join(ownerHome, 'projects', 'shared-by-peer.jsonl'), 'utf8')).toBe(
      'keep-me'
    )
  })

  it('refuses inspection and deletion when CLAUDE_CONFIG_DIR overlaps the profile home', async () => {
    const { dataRoot, userHome } = setupRoot()
    const { home } = createProfile(dataRoot, 'acct-overlap')

    const inspection = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-overlap',
      userHome,
      userConfigDir: home
    })
    expect(inspection.status).toBe('unavailable')
    await expect(
      removeClaudeProfileFolder({
        dataRoot,
        accountId: 'acct-overlap',
        userHome,
        userConfigDir: home,
        deleteHistory: true
      })
    ).rejects.toBeInstanceOf(ClaudeProfileSurfaceError)
  })

  it('protects nested reverse-shared symlinks inside System default projects during inspection and delete', async () => {
    const { dataRoot, userHome, defaultHome } = setupRoot()
    const { home } = createProfile(dataRoot, 'acct-nested-rev')
    mkdirSync(join(home, 'projects', 'shared-p'), { recursive: true })
    mkdirSync(join(home, 'projects', 'peer-p'), { recursive: true })
    mkdirSync(join(home, 'projects', 'private-p'), { recursive: true })
    writeFileSync(join(home, 'projects', 'shared-p', 'keep.jsonl'), 'shared-content')
    writeFileSync(join(home, 'projects', 'peer-p', 'peer.jsonl'), 'peer-content')
    writeFileSync(join(home, 'projects', 'private-p', 'drop.jsonl'), '12345')
    // Sibling home resolves inside account/home (descendant) while System default links another subtree.
    const peerFolder = join(dataRoot, 'claude-profiles', 'acct-desc-peer')
    mkdirSync(peerFolder, { recursive: true })
    symlinkSync(join(home, 'projects', 'peer-p'), join(peerFolder, 'home'), linkType)
    symlinkSync(
      join(home, 'projects', 'shared-p'),
      join(defaultHome, 'projects', 'shared-p'),
      linkType
    )

    const measured = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-nested-rev',
      userHome
    })
    expect(measured).toEqual({
      status: 'measured',
      ownHistoryBytes: 5,
      ownHistoryFileCount: 1,
      profileHomePath: home
    })

    await removeClaudeProfileFolder({
      dataRoot,
      accountId: 'acct-nested-rev',
      userHome,
      deleteHistory: true
    })
    expect(existsSync(join(home, 'projects', 'private-p'))).toBe(false)
    expect(readFileSync(join(home, 'projects', 'peer-p', 'peer.jsonl'), 'utf8')).toBe(
      'peer-content'
    )
    expect(readFileSync(join(home, 'projects', 'shared-p', 'keep.jsonl'), 'utf8')).toBe(
      'shared-content'
    )
    expect(readFileSync(join(defaultHome, 'projects', 'shared-p', 'keep.jsonl'), 'utf8')).toBe(
      'shared-content'
    )
  })

  it('aborts and enforces timeout during inspection preflight without scanning', async () => {
    const { dataRoot, userHome } = setupRoot()
    const { home } = createProfile(dataRoot, 'acct-abort')
    mkdirSync(join(home, 'projects'), { recursive: true })
    writeFileSync(join(home, 'projects', 'chat.jsonl'), 'abcdef')

    const controller = new AbortController()
    controller.abort()
    const aborted = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-abort',
      userHome,
      signal: controller.signal
    })
    expect(aborted).toEqual({
      status: 'unavailable',
      reason: 'Measurement was cancelled.',
      profileHomePath: home
    })

    const timedOut = await inspectClaudeProfileRemoval({
      dataRoot,
      accountId: 'acct-abort',
      userHome,
      timeoutMs: -1
    })
    expect(timedOut).toEqual({
      status: 'unavailable',
      reason: 'Timed out measuring account conversations.',
      profileHomePath: home
    })
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'throws in keep mode when credentials cannot be removed instead of reporting success',
    async () => {
      const { dataRoot, userHome } = setupRoot()
      const { home } = createProfile(dataRoot, 'acct-locked')
      mkdirSync(join(home, 'projects'), { recursive: true })
      writeFileSync(join(home, 'projects', 'chat.jsonl'), 'keep')
      chmodSync(home, 0o500)
      try {
        await expect(
          removeClaudeProfileFolder({
            dataRoot,
            accountId: 'acct-locked',
            userHome,
            deleteHistory: false
          })
        ).rejects.toThrow()
        expect(existsSync(join(home, '.credentials.json'))).toBe(true)
      } finally {
        chmodSync(home, 0o700)
      }
    }
  )

  it('filters active vs retained homes asynchronously and preserves fallback marker recovery', async () => {
    const { dataRoot, userHome } = setupRoot()
    const { home: activeHome } = createProfile(dataRoot, 'acct-active')
    const { folder: fallbackFolder, home: fallbackHome } = createProfile(dataRoot, 'acct-fallback')
    rmSync(join(fallbackFolder, 'profile.json'))
    const { home: keptHome } = createProfile(dataRoot, 'acct-kept')
    mkdirSync(join(keptHome, 'projects'), { recursive: true })
    writeFileSync(join(keptHome, 'projects', 'chat.jsonl'), 'kept')
    await removeClaudeProfileFolder({
      dataRoot,
      accountId: 'acct-kept',
      userHome,
      deleteHistory: false
    })

    const active = await listClaudeProfileHomesAsync(dataRoot)
    const allHistory = await listClaudeProfileHistoryHomesAsync(dataRoot)
    expect(active).toEqual(expect.arrayContaining([activeHome, fallbackHome]))
    expect(active).not.toContain(keptHome)
    expect(allHistory).toEqual(expect.arrayContaining([activeHome, fallbackHome, keptHome]))
  })

  it('refuses WSL removal when running state is unverifiable or distro is stopped and installed', async () => {
    await expect(
      assertWslDistroCanRemoveAccount('Ubuntu', 'unverifiable', false, async () => ['Ubuntu'])
    ).rejects.toBeInstanceOf(ClaudeProfileSurfaceError)
    await expect(
      assertWslDistroCanRemoveAccount('Ubuntu', 'stopped', false, async () => ['Ubuntu'])
    ).rejects.toBeInstanceOf(ClaudeProfileSurfaceError)
    await expect(
      assertWslDistroCanRemoveAccount('Ubuntu', 'stopped', true, async () => [])
    ).rejects.toBeInstanceOf(ClaudeProfileSurfaceError)
    await expect(
      assertWslDistroCanRemoveAccount('Ubuntu', 'stopped', false, async () => ['Debian'])
    ).resolves.toBe('skip-removed-distro')
    await expect(
      assertWslDistroCanRemoveAccount('Ubuntu', 'running', false, async () => ['Ubuntu'])
    ).resolves.toBe('run')
  })

  it('cancels prior local IPC removal inspection on cancel or superseded open', async () => {
    const handlers = new Map<string, IpcHandleListener>()
    const signals: AbortSignal[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const claudeAccounts: Pick<ClaudeAccountService, 'inspectAccountRemoval'> = {
      inspectAccountRemoval: vi.fn(async (_id: string, signal?: AbortSignal) => {
        if (signal) {
          signals.push(signal)
        }
        if (signals.length === 1) {
          await firstGate
        }
        return {
          status: 'measured' as const,
          ownHistoryBytes: 10,
          ownHistoryFileCount: 1,
          profileHomePath: '/tmp/home'
        }
      })
    }
    registerClaudeAccountIpcHandlers(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only invokes inspectRemoval and cancelInspectRemoval
      claudeAccounts as ClaudeAccountService,
      vi.fn(async () => undefined),
      {
        handle: (channel, listener) => {
          handlers.set(channel, listener)
        }
      }
    )
    const sender = { id: 7, once: vi.fn(), removeListener: vi.fn() }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler only reads event.sender id and lifecycle hooks
    const event = { sender } as unknown as IpcMainInvokeEvent
    const inspect = handlers.get('claudeAccounts:inspectRemoval')!
    const cancel = handlers.get('claudeAccounts:cancelInspectRemoval')!

    const p1 = Promise.resolve(inspect(event, { accountId: 'a1' }))
    expect(signals[0]?.aborted).toBe(false)
    const p2 = Promise.resolve(inspect(event, { accountId: 'a2' }))
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
    releaseFirst()
    await Promise.all([p1, p2])

    const p3 = Promise.resolve(inspect(event, { accountId: 'a3' }))
    cancel(event)
    expect(signals[2]?.aborted).toBe(true)
    await p3
  })

  it.skipIf(process.platform !== 'linux')(
    'WSL POSIX guest scripts preserve owned history in keep mode and protect nested shared targets in delete mode',
    () => {
      const { dataRoot, defaultHome } = setupRoot()
      const profilesRoot = join(dataRoot, 'claude-profiles')
      const { folder, home } = createProfile(dataRoot, 'acct-wsl')
      mkdirSync(join(home, 'projects', 'shared-p'), { recursive: true })
      mkdirSync(join(home, 'projects', 'peer-p'), { recursive: true })
      mkdirSync(join(home, 'projects', 'private-p'), { recursive: true })
      mkdirSync(join(home, 'transcripts', 'empty-sub'), { recursive: true })
      writeFileSync(join(home, 'projects', 'shared-p', 'keep.jsonl'), 'shared-wsl')
      writeFileSync(join(home, 'projects', 'peer-p', 'peer.jsonl'), 'peer-wsl')
      writeFileSync(join(home, 'projects', 'private-p', 'wsl.jsonl'), '1234567')
      const peerFolder = join(profilesRoot, 'acct-wsl-peer')
      mkdirSync(peerFolder, { recursive: true })
      symlinkSync(join(home, 'projects', 'peer-p'), join(peerFolder, 'home'))
      symlinkSync(join(home, 'projects', 'shared-p'), join(defaultHome, 'projects', 'shared-p'))
      linkSync(join(defaultHome, 'history.jsonl'), join(home, 'history.jsonl'))

      const inspectOut = execFileSync(
        '/bin/sh',
        ['-c', WSL_INSPECT_CLAUDE_REMOVAL_SCRIPT, '_', folder, home, defaultHome, profilesRoot],
        { encoding: 'utf8' }
      )
      expect(parseWslClaudeRemovalInspection(inspectOut, home)).toEqual({
        status: 'measured',
        ownHistoryBytes: 7,
        ownHistoryFileCount: 1,
        profileHomePath: home
      })

      execFileSync('/bin/sh', [
        '-c',
        WSL_REMOVE_CLAUDE_ACCOUNT_SCRIPT,
        '_',
        folder,
        home,
        defaultHome,
        profilesRoot,
        'keep'
      ])
      expect(existsSync(join(home, '.credentials.json'))).toBe(false)
      expect(existsSync(join(home, 'transcripts'))).toBe(false)
      expect(existsSync(join(home, 'history.jsonl'))).toBe(false)
      expect(readFileSync(join(home, 'projects', 'private-p', 'wsl.jsonl'), 'utf8')).toBe('1234567')
      expect(readFileSync(join(defaultHome, 'history.jsonl'), 'utf8')).toBe('shared-history\n')

      execFileSync('/bin/sh', [
        '-c',
        WSL_REMOVE_CLAUDE_ACCOUNT_SCRIPT,
        '_',
        folder,
        home,
        defaultHome,
        profilesRoot,
        'delete'
      ])
      expect(existsSync(join(home, 'projects', 'private-p'))).toBe(false)
      expect(readFileSync(join(home, 'projects', 'peer-p', 'peer.jsonl'), 'utf8')).toBe('peer-wsl')
      expect(readFileSync(join(home, 'projects', 'shared-p', 'keep.jsonl'), 'utf8')).toBe(
        'shared-wsl'
      )
      expect(readFileSync(join(defaultHome, 'projects', 'shared-p', 'keep.jsonl'), 'utf8')).toBe(
        'shared-wsl'
      )
    }
  )
})
