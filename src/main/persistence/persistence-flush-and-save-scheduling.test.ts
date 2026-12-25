import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync, mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  closeTestStores,
  createSqliteTestStore,
  testState,
  createStore,
  withPlatform,
  writeDataFile,
  makeRepo
} from './persistence-test-harness'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import { ProfileStateSqliteAuthority } from './profile-state/profile-state-sqlite-authority'
import { loadWslMoveFenceAndMovedChats } from './moving-wsl-projects/desktop-state/wsl-moved-chat-record-startup'
import './persistence-session-fixtures'
import '../../shared/orca-profiles/constants'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'

import '../observability/tracer'
import { _resetPtyBindingSpanSamplingForTests } from './loading-store/terminal-bindings/pty-binding-span'

type PrCacheEntry = PersistedState['githubCache']['pr'][string]

// Omit `data` so the reload assertions compare exactly the fetchedAt each profile persisted.
function dataLessPrCacheEntry(fetchedAt: number): PrCacheEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the store persists cache entries opaquely and never reads `data` on this path; the reload assertions require the field to stay absent.
  return { fetchedAt } as PrCacheEntry
}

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

  it('keeps a paused journal visible during a failed settlement write', async () => {
    const paused = { host: { pending: true, uncertain: true } }
    writeDataFile({ settings: { remoteHostChatNamingPushState: paused } })
    const store = createStore()
    await store.flushPendingOrThrowAsync()
    let duringWrite: unknown
    vi.spyOn(
      ProfileStateSqliteAuthority.prototype,
      'writeSerializedDomains'
    ).mockImplementationOnce(() => {
      duringWrite = store.getSettings().remoteHostChatNamingPushState
      throw new Error('settlement failed')
    })
    await expect(
      store.updateSettingsAndFlush({
        remoteHostChatNamingPushState: { host: { snapshot: true } }
      })
    ).rejects.toThrow('settlement failed')
    expect(duringWrite).toEqual(paused)
    expect(store.getSettings().remoteHostChatNamingPushState).toEqual(paused)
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

  it('preserves a later transcript opt-out that matches the failed durable write', async () => {
    const store = createStore()
    store.updateSettings({ deleteChatHistoryWithWorkspace: true })
    await store.flushPendingOrThrowAsync()
    const write = vi
      .spyOn(ProfileStateSqliteAuthority.prototype, 'writeSerializedDomains')
      .mockImplementationOnce(() => {
        store.updateSettings({ deleteAgentTranscriptsWithWorkspace: false })
        throw new Error('settings write failed')
      })
    try {
      await expect(
        store.updateSettingsAndFlush({ deleteChatHistoryWithWorkspace: false })
      ).rejects.toThrow('settings write failed')
    } finally {
      write.mockRestore()
    }
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    expect(createStore().getSettings()).toMatchObject({
      deleteOrcaChatsWithWorkspace: true,
      deleteAgentTranscriptsWithWorkspace: false,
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

    expect(await store.gcStaleWorktreeMeta()).toBe(1)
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

    const gc = store.gcStaleWorktreeMeta()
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

    expect(await createStore().gcStaleWorktreeMeta()).toBe(0)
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

      expect(await store.gcStaleWorktreeMeta()).toBe(0)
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
    await store.gcStaleWorktreeMeta()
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
      await store.gcStaleWorktreeMeta()
      expect(Object.keys(store.getAllWorktreeMeta())).toContain(wslLinkedKey)
    })
  })

  it('keeps the GitHub cache scoped to explicit profile data files', async () => {
    const profileADir = join(testState.dir, 'profiles', 'a')
    const profileBDir = join(testState.dir, 'profiles', 'b')
    const profileADataFile = join(profileADir, 'orca-data.json')
    const profileBDataFile = join(profileBDir, 'orca-data.json')
    mkdirSync(profileADir, { recursive: true })
    mkdirSync(profileBDir, { recursive: true })

    vi.resetModules()
    const { Store } = await import('./loading-store/store')
    const { initDataPath } = await import('./loading-store/user-data-path')
    initDataPath()
    const profileAStore = createSqliteTestStore(Store, { dataFile: profileADataFile })
    profileAStore.setGitHubCache({ pr: { 'o/r#a': dataLessPrCacheEntry(10) }, issue: {} })
    await profileAStore.flushPendingOrThrowAsync()

    const profileBStore = createSqliteTestStore(Store, { dataFile: profileBDataFile })
    expect(profileBStore.getGitHubCache().pr['o/r#a']).toBeUndefined()
    profileBStore.setGitHubCache({ pr: { 'o/r#b': dataLessPrCacheEntry(20) }, issue: {} })
    await profileBStore.flushPendingOrThrowAsync()

    const restartedProfileA = createSqliteTestStore(Store, { dataFile: profileADataFile })
    const restartedProfileB = createSqliteTestStore(Store, { dataFile: profileBDataFile })
    expect(restartedProfileA.getGitHubCache().pr['o/r#a']).toEqual({ fetchedAt: 10 })
    expect(restartedProfileA.getGitHubCache().pr['o/r#b']).toBeUndefined()
    expect(restartedProfileB.getGitHubCache().pr['o/r#b']).toEqual({ fetchedAt: 20 })
  })
})
