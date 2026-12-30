import { ClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-router'
import { ClaudeAccountSelection } from '../claude-accounts/selection/claude-account-selection'
import { CodexAccountSelection } from '../codex-accounts/account-management/codex-account-selection'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { existsSync, writeFileSync, rmSync, mkdtempSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  readPersistedState,
  closeTestStores,
  testState,
  createStore,
  withPlatform,
  writeDataFile,
  makeRepo
} from './persistence-test-harness'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { ProfileStateSqliteAuthority } from './profile-state/profile-state-sqlite-authority'
import { RuntimeClientSettingsController } from '../runtime/client/settings/runtime-client-settings'
import { loadWslMoveFenceAndMovedChats } from './moving-wsl-projects/desktop-state/wsl-moved-chat-record-startup'
import './persistence-session-fixtures'
import '../../shared/orca-profiles/constants'

import '../observability/tracer'
import { _resetPtyBindingSpanSamplingForTests } from './loading-store/terminal-bindings/pty-binding-span'

const { loadUserSshConfigMock, sshConfigHostsToTargetsMock } = vi.hoisted(() => ({
  loadUserSshConfigMock: vi.fn(),
  sshConfigHostsToTargetsMock: vi.fn()
}))

vi.mock('../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: loadUserSshConfigMock,
  sshConfigHostsToTargets: sshConfigHostsToTargetsMock
}))
const { trackMock, getCohortAtEmitMock } = vi.hoisted(() => ({
  trackMock: vi.fn(),
  getCohortAtEmitMock: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => testState.dir
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => {
      const decoded = ciphertext.toString('utf-8')
      if (!decoded.startsWith('encrypted:')) {
        throw new Error('invalid ciphertext')
      }
      return decoded.slice('encrypted:'.length)
    }
  }
}))

vi.mock('../telemetry/client', () => ({
  track: trackMock
}))

vi.mock('../telemetry/cohort-classifier', () => ({
  getCohortAtEmit: getCohortAtEmitMock
}))

describe('Store', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-test-'))
    trackMock.mockReset()
    getCohortAtEmitMock.mockReset()
    getCohortAtEmitMock.mockReturnValue({ nth_repo_added: 2 })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    _resetPtyBindingSpanSamplingForTests()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  async function savedAccount(provider: 'claude' | 'codex') {
    const store = createStore()
    const home = join(testState.dir, 'saved')
    const login = join(home, provider === 'claude' ? '.credentials.json' : 'auth.json')
    mkdirSync(home)
    writeFileSync(login, 'fixture')
    const account = {
      id: 'a',
      email: 'a@example.test',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
    await store.updateSettingsAndFlush(
      provider === 'claude'
        ? {
            claudeManagedAccounts: [
              {
                ...account,
                managedAuthPath: home,
                managedAuthRuntime: 'host',
                authMethod: 'subscription-oauth'
              }
            ]
          }
        : {
            codexManagedAccounts: [
              { ...account, managedHomePath: home, managedHomeRuntime: 'host' }
            ]
          }
    )
    const removeLogin = async () => rmSync(login, { force: true })
    const selection =
      provider === 'claude'
        ? new ClaudeAccountSelection(
            store,
            {
              evictInactiveClaudeCache: vi.fn(),
              refreshForClaudeAccountChange: vi.fn().mockResolvedValue(undefined)
            },
            {
              router: new ClaudeProfileRouter({
                getSettings: () => store.getSettings(),
                dataRoot: testState.dir,
                userHome: testState.dir,
                env: {}
              }),
              syncForCurrentSelection: vi.fn(),
              publishAll: vi.fn(),
              prepareAccountFolder: vi.fn(),
              removeAccountFolder: removeLogin
            }
          )
        : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only removal runs, with an isolated login file.
          new CodexAccountSelection({
            store,
            lifecycle: {},
            rateLimits: { evictInactiveCodexCache: vi.fn() },
            runtimeHome: { syncForCurrentSelection: vi.fn() },
            removeManagedHome: removeLogin,
            discardResetAttempts: vi.fn(),
            resolveSystemDefault: vi.fn()
          } as unknown as ConstructorParameters<typeof CodexAccountSelection>[0])
    await store.updateSettingsAndFlush({ pausedAccounts: { [provider]: ['a'] } })
    return { selection, login, store }
  }

  it.each(['claude', 'codex'] as const)(
    'saves the %s removal before returning even if Orca stops immediately',
    async (provider) => {
      const { selection, login, store } = await savedAccount(provider)
      const announced = {}
      store.onSettingsChanged((updates) => Object.assign(announced, updates))
      await selection.remove('a')
      expect(existsSync(login)).toBe(false)
      expect(readPersistedState().settings[`${provider}ManagedAccounts`]).toEqual([])
      expect(announced).toMatchObject({ providerAccountOrder: { [provider]: [] } })
      expect(announced).toHaveProperty('pausedAccounts', {})
      expect(announced).not.toHaveProperty('notifications')
    }
  )

  it('keeps the Codex login when saving fails and lets the user retry', async () => {
    const { selection, login, store } = await savedAccount('codex')
    vi.spyOn(
      ProfileStateSqliteAuthority.prototype,
      'writeSerializedDomains'
    ).mockImplementationOnce(() => {
      throw new Error('settings write failed')
    })
    await expect(selection.remove('a')).rejects.toThrow('settings write failed')
    expect(existsSync(login)).toBe(true)
    expect(store.getSettings()).toMatchObject({
      pausedAccounts: { codex: ['a'] },
      providerAccountOrder: { codex: ['a'] }
    })
    await selection.remove('a')
    expect(existsSync(login)).toBe(false)
    expect(readPersistedState().settings.codexManagedAccounts).toEqual([])
  })

  it('does not restore a Codex selection cleared ahead of a queued removal', async () => {
    const { selection, store } = await savedAccount('codex')
    const [account] = store.getSettings().codexManagedAccounts
    store.updateSettings({
      codexManagedAccounts: [account, { ...account, id: 'b' }],
      activeCodexManagedAccountId: 'b',
      activeCodexManagedAccountIdsByRuntime: { host: 'b', wsl: {} }
    })
    const cleared = store.updateSettingsAndFlush({
      activeCodexManagedAccountId: null,
      activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} }
    })
    await Promise.all([cleared, selection.remove('a')])
    expect(readPersistedState().settings.activeCodexManagedAccountIdsByRuntime?.host).toBeNull()
  })

  it('keeps durable profile persistence writable after rejected custom preset upserts', async () => {
    const store = createStore()
    const settings = new RuntimeClientSettingsController(store)
    const baseAgent = {
      label: 'Wrapper',
      command: '/opt/bin/my-agent',
      promptInjectionMode: 'argv' as const
    }

    await expect(
      settings.mutateAgentLaunch({
        type: 'custom-terminal-agent-upsert',
        agent: { id: 'custom-terminal:a', ...baseAgent, command: 'my-agent --flag' }
      })
    ).rejects.toThrow('Move flags to Arguments')

    const first = await settings.mutateAgentLaunch({
      type: 'custom-terminal-agent-upsert',
      agent: { id: 'custom-terminal:a', ...baseAgent, env: { A: '1', B: '2' } }
    })
    expect(first.customTerminalAgents).toHaveLength(1)

    const extraEnv = Object.fromEntries(
      Array.from({ length: 32 }, (_, index) => [`V${index}`, String(index)])
    )
    await expect(
      settings.mutateAgentLaunch({
        type: 'custom-terminal-agent-upsert',
        agent: { id: 'custom-terminal:a', ...baseAgent, env: extraEnv }
      })
    ).rejects.toThrow('At most 32 environment variables are allowed')
    expect(store.getSettings().customTerminalAgents?.[0]?.env).toEqual({ A: '1', B: '2' })

    const after = await settings.mutateAgentLaunch({
      type: 'custom-terminal-agent-upsert',
      agent: { id: 'custom-terminal:a', ...baseAgent, label: 'Saved Again' }
    })
    expect(after.customTerminalAgents?.[0]?.label).toBe('Saved Again')

    await closeTestStores()
    const reloaded = createStore()
    expect(reloaded.getSettings().customTerminalAgents?.[0]?.label).toBe('Saved Again')
    expect(reloaded.getSettings().customTerminalAgents?.[0]?.env).toEqual({ A: '1', B: '2' })
  })

  it('keeps Orca cleanup off after a failed opt-in, another save and a restart', async () => {
    writeDataFile({
      settings: {
        deleteOrcaChatsWithWorkspace: false,
        deleteAgentTranscriptsWithWorkspace: true,
        deleteChatHistoryWithWorkspace: false
      }
    })
    const store = createStore()
    await store.flushPendingOrThrowAsync()
    const write = vi
      .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
      .mockImplementationOnce(() => {
        throw new Error('settings write failed')
      })
    try {
      await expect(
        store.updateSettingsAndFlush({ deleteOrcaChatsWithWorkspace: true })
      ).rejects.toThrow('settings write failed')
    } finally {
      write.mockRestore()
    }
    store.updateSettings({ theme: 'light' })
    await store.flushPendingOrThrowAsync()
    await closeTestStores()

    expect(createStore().getSettings()).toMatchObject({
      theme: 'light',
      deleteOrcaChatsWithWorkspace: false,
      deleteAgentTranscriptsWithWorkspace: true,
      deleteChatHistoryWithWorkspace: false
    })
  })

  it('garbage-collects stale local worktreeMeta after load with a 30-day grace', async () => {
    const OLD = Date.now() - 40 * 24 * 60 * 60 * 1000
    const RECENT = Date.now() - 1 * 24 * 60 * 60 * 1000
    const worktreePath = (name: string): string => join(testState.dir, 'worktrees', name)
    const meta = (lastActivityAt: number, extra: Record<string, unknown> = {}) => ({
      displayName: '',
      comment: '',
      lastActivityAt,
      ...extra
    })
    // A live sibling proves the worktrees' volume is mounted.
    const liveKey = `r1::${worktreePath('live')}`
    const deadKey = `r1::${worktreePath('dead')}`
    const recentKey = `r1::${worktreePath('recent')}`
    const sshKey = `ssh-repo::/home/alice/gone`
    const remoteHostKey = `r1::${worktreePath('remote-host')}`
    const orphanKey = `removed-repo::${worktreePath('orphan')}`
    const wslKey = `r1::\\\\wsl$\\Ubuntu\\home\\gone`

    mkdirSync(worktreePath('live'), { recursive: true })
    writeDataFile({
      repos: [
        makeRepo({ path: testState.dir }),
        makeRepo({ id: 'ssh-repo', path: '/home/alice/repo', connectionId: 'conn-1' })
      ],
      worktreeMeta: {
        [liveKey]: meta(OLD),
        [deadKey]: meta(OLD),
        [recentKey]: meta(RECENT),
        [sshKey]: meta(OLD),
        [remoteHostKey]: meta(OLD, { hostId: 'ssh:conn-1' }),
        [orphanKey]: meta(OLD),
        [wslKey]: meta(OLD)
      },
      worktreeLineageById: { [deadKey]: { parentWorktreeId: liveKey } }
    })
    // As startup does: a readable moved-chat record lets the load sweep drop the orphan's state.
    await loadWslMoveFenceAndMovedChats(testState.dir)

    const store = createStore()
    expect(Object.keys(store.getAllWorktreeMeta())).toContain(deadKey)

    expect(await store.parts.metadata.gcStaleWorktreeMeta()).toBe(1)
    const kept = Object.keys(store.getAllWorktreeMeta())

    expect(kept).toContain(liveKey)
    expect(kept).toContain(recentKey)
    expect(kept).toContain(sshKey)
    expect(kept).toContain(remoteHostKey)
    expect(kept).toContain(wslKey)
    expect(kept).not.toContain(deadKey)
    expect(kept).not.toContain(orphanKey)
    expect(store.getWorktreeLineage(deadKey)).toBeUndefined()
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    expect(Object.keys(createStore().getAllWorktreeMeta())).not.toContain(deadKey)
  })

  it('keeps stale worktreeMeta the user edits while the GC probes run', async () => {
    const root = join(testState.dir, 'worktrees')
    const key = `r1::${join(root, 'gone')}`
    mkdirSync(join(root, 'live'), { recursive: true })
    const meta = { displayName: '', comment: '', lastActivityAt: 1 }
    writeDataFile({
      repos: [makeRepo({ path: testState.dir })],
      worktreeMeta: { [`r1::${join(root, 'live')}`]: meta, [key]: meta }
    })
    const store = createStore()

    const gc = store.parts.metadata.gcStaleWorktreeMeta()
    store.setWorktreeMeta(hostWorktreeTarget({ id: key, hostId: 'local' }), { comment: 'keep' })

    expect(await gc).toBe(0)
    expect(store.getAllWorktreeMeta()[key]).toMatchObject({ comment: 'keep' })
  })

  it('keeps idle worktreeMeta whose worktree links to an unplugged drive', async () => {
    const root = join(testState.dir, 'worktrees')
    const key = `r1::${join(root, 'feat')}`
    mkdirSync(join(root, 'live'), { recursive: true })
    symlinkSync(join(testState.dir, 'unplugged-drive', 'feat'), join(root, 'feat'), 'junction')
    const meta = { displayName: '', comment: '', lastActivityAt: 1 }
    writeDataFile({
      repos: [makeRepo({ path: testState.dir })],
      worktreeMeta: { [`r1::${join(root, 'live')}`]: meta, [key]: meta }
    })

    expect(await createStore().parts.metadata.gcStaleWorktreeMeta()).toBe(0)
  })

  it.each([
    ['is gone', false],
    ['left its empty mount folder', true]
  ])(
    'keeps idle worktreeMeta while the unplugged drive of its repo %s',
    async (_name, leavesFolder) => {
      const drive = join(testState.dir, 'unplugged-drive')
      if (leavesFolder) {
        mkdirSync(drive)
      }
      const key = `r1::${join(drive, 'linked')}`
      writeDataFile({
        repos: [makeRepo({ path: drive })],
        worktreeMeta: {
          [key]: {
            displayName: 'Payments rewrite',
            comment: 'ask Ana first',
            lastActivityAt: 1
          }
        }
      })

      const store = createStore()

      expect(await store.parts.metadata.gcStaleWorktreeMeta()).toBe(0)
      expect(store.getAllWorktreeMeta()[key]).toMatchObject({
        displayName: 'Payments rewrite',
        comment: 'ask Ana first'
      })
    }
  )

  it('never GCs folder-workspace instance metas — the meta IS the workspace', async () => {
    const OLD = Date.now() - 40 * 24 * 60 * 60 * 1000
    const folderInstanceKey = `r1::${join(testState.dir, 'gone-folder')}::workspace:11111111-1111-4111-8111-111111111111`
    writeDataFile({
      repos: [makeRepo({ kind: 'folder' })],
      worktreeMeta: {
        [folderInstanceKey]: { displayName: 'Session A', comment: '', lastActivityAt: OLD }
      }
    })

    const store = createStore()
    await store.parts.metadata.gcStaleWorktreeMeta()
    expect(Object.keys(store.getAllWorktreeMeta())).toContain(folderInstanceKey)
  })

  it('never GCs Linux-style WSL worktree paths on Windows', async () => {
    const OLD = Date.now() - 40 * 24 * 60 * 60 * 1000
    const wslLinkedKey = 'r1::/home/user/gone-worktree'
    writeDataFile({
      repos: [makeRepo()],
      worktreeMeta: {
        [wslLinkedKey]: { displayName: '', comment: '', lastActivityAt: OLD }
      }
    })

    await withPlatform('win32', async () => {
      const store = createStore()
      await store.parts.metadata.gcStaleWorktreeMeta()
      expect(Object.keys(store.getAllWorktreeMeta())).toContain(wslLinkedKey)
    })
  })
})
