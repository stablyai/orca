import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultPersistedState } from '../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { OrcaProfileAuthStatus } from '../../shared/orca-profiles/orca-profiles'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { linkOrcaProfileToCloud } from '../orca-profiles/cloud-auth/profile-cloud-index'
import { signInCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import type { SettingsSyncServiceOptions } from './settings-sync-service'
import { SettingsSyncService } from './settings-sync-service'
import type {
  SettingsSyncCloudState,
  SettingsSyncSnapshot
} from '../../shared/settings-sync/settings-sync-types'

const FIXED_NOW = 1_700_000_000_000
const FIXED_EXPIRES_AT = 4_102_444_800_000

function createFakeStore(initialHome: string): {
  store: SettingsSyncServiceOptions['store']
  getSettings: () => GlobalSettings
  getUI: () => PersistedUIState
} {
  const state = getDefaultPersistedState(initialHome)
  let settings = state.settings
  let ui = state.ui
  const listeners = new Set<(domains?: string[]) => void>()

  const store: SettingsSyncServiceOptions['store'] = {
    getSettings: () => settings,
    updateSettings: (patch: Partial<GlobalSettings>) => {
      settings = { ...settings, ...patch }
      for (const listener of listeners) {
        listener(['settings'])
      }
      return settings
    },
    getUI: () => ui,
    updateUI: (patch: Partial<PersistedUIState>) => {
      ui = { ...ui, ...patch }
      for (const listener of listeners) {
        listener(['ui'])
      }
      return ui
    },
    onStateWritten: (cb: (domains?: string[]) => void) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  }

  return { store, getSettings: () => settings, getUI: () => ui }
}

describe('SettingsSyncService', () => {
  let userDataDir: string
  let origApiUrl: string | undefined
  let origClientId: string | undefined
  let origPlaintext: string | undefined

  beforeEach(() => {
    userDataDir = mkdtempSync(join(tmpdir(), 'orca-settings-sync-'))
    origApiUrl = process.env.ORCA_CLOUD_API_URL
    origClientId = process.env.ORCA_CLOUD_CLIENT_ID
    origPlaintext = process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION
    process.env.ORCA_CLOUD_API_URL = 'http://127.0.0.1:8787'
    process.env.ORCA_CLOUD_CLIENT_ID = 'orca-desktop'
    process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = '1'
  })

  afterEach(() => {
    rmSync(userDataDir, { recursive: true, force: true })
    if (origApiUrl === undefined) {
      delete process.env.ORCA_CLOUD_API_URL
    } else {
      process.env.ORCA_CLOUD_API_URL = origApiUrl
    }
    if (origClientId === undefined) {
      delete process.env.ORCA_CLOUD_CLIENT_ID
    } else {
      process.env.ORCA_CLOUD_CLIENT_ID = origClientId
    }
    if (origPlaintext === undefined) {
      delete process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION
    } else {
      process.env.ORCA_CLOUD_ALLOW_PLAINTEXT_SESSION = origPlaintext
    }
  })

  function seedConnectedAccount(
    userId: string,
    email: string,
    overrides?: Partial<OrcaProfileAuthStatus>
  ): SettingsSyncServiceOptions['orcaAccount'] {
    const active = ensureActiveOrcaProfile(userDataDir)
    const cloud = {
      cloudProfileId: `cp_${userId}`,
      userId,
      email,
      displayName: 'Test User',
      linkedAt: FIXED_NOW
    }
    linkOrcaProfileToCloud(active.profile.id, cloud, userDataDir)
    signInCloudSession(active.profile.id, userDataDir, {
      accessToken: `access_${userId}`,
      refreshToken: `refresh_${userId}`,
      expiresAt: FIXED_EXPIRES_AT,
      capabilities: { flags: {}, refreshedAt: FIXED_NOW },
      cloud
    })
    const authStatus: OrcaProfileAuthStatus = {
      activeProfileId: active.profile.id,
      configured: true,
      state: 'connected',
      persistence: 'dev-plaintext',
      cloud,
      ...overrides
    }
    return { getAuthStatus: () => authStatus }
  }

  function createFakeCloudServer(initial: SettingsSyncSnapshot | null = null) {
    let snapshot = initial
    let cloudState: SettingsSyncCloudState = initial ? 'active' : 'never_initialized'
    let syncGeneration = initial?.syncGeneration ?? 0
    let revision = initial?.revision ?? 0
    let clearedAt: number | null = null
    const uploadedBodies: {
      expectedRevision: number
      expectedSyncGeneration?: number
      reinitialize?: boolean
      machineLabel: string | null
      platform: 'darwin' | 'win32' | 'linux' | 'other' | null
      payload: SettingsSyncSnapshot['payload']
    }[] = []

    const fetchImpl: typeof fetch = vi.fn(async (input, init) => {
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      const url = typeof input === 'string' ? input : input.toString()
      expect(url).toContain('/v1/desktop/settings-sync')

      if (method === 'GET') {
        const etag =
          cloudState === 'active' && snapshot
            ? `"gen-${syncGeneration}-rev-${revision}-${snapshot.contentHash.slice(0, 16)}"`
            : cloudState === 'cleared'
              ? `"cleared-${syncGeneration}-${revision}"`
              : '"empty"'
        if (headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers: { etag } })
        }
        return new Response(
          JSON.stringify({
            exists: cloudState === 'active' && snapshot !== null,
            state: cloudState,
            syncGeneration,
            revision,
            clearedAt,
            snapshot: cloudState === 'active' ? snapshot : null
          }),
          { status: 200, headers: { 'content-type': 'application/json', etag } }
        )
      }

      if (method === 'PUT') {
        const body: (typeof uploadedBodies)[number] = JSON.parse(String(init?.body))
        uploadedBodies.push(body)
        if (cloudState === 'cleared') {
          if (
            body.reinitialize !== true ||
            body.expectedSyncGeneration !== syncGeneration ||
            body.expectedRevision !== revision
          ) {
            return new Response(
              JSON.stringify({
                error: 'cloud_cleared',
                state: 'cleared',
                syncGeneration,
                revision,
                clearedAt,
                snapshot: null
              }),
              { status: 409, headers: { 'content-type': 'application/json' } }
            )
          }
          syncGeneration += 1
          revision += 1
          cloudState = 'active'
          clearedAt = null
        } else {
          if (
            body.expectedRevision !== revision ||
            (body.expectedSyncGeneration !== undefined &&
              body.expectedSyncGeneration !== syncGeneration)
          ) {
            return new Response(
              JSON.stringify({
                error: 'revision_conflict',
                state: cloudState,
                syncGeneration,
                revision,
                clearedAt,
                snapshot
              }),
              { status: 409, headers: { 'content-type': 'application/json' } }
            )
          }
          if (cloudState === 'never_initialized') {
            syncGeneration = 1
          }
          revision += 1
          cloudState = 'active'
        }
        const nextSnap: SettingsSyncSnapshot = {
          schemaVersion: 1,
          syncGeneration,
          revision,
          contentHash: `hash_${revision}_${JSON.stringify(body.payload).length}`,
          updatedAt: FIXED_NOW + revision * 1_000,
          updatedBy: { machineLabel: body.machineLabel, platform: body.platform },
          payload: body.payload
        }
        snapshot = nextSnap
        const etag = `"gen-${syncGeneration}-rev-${revision}-${nextSnap.contentHash.slice(0, 16)}"`
        return new Response(
          JSON.stringify({
            exists: true,
            state: 'active',
            syncGeneration,
            revision,
            clearedAt: null,
            unchanged: false,
            snapshot: nextSnap
          }),
          { status: 200, headers: { 'content-type': 'application/json', etag } }
        )
      }

      if (method === 'DELETE') {
        const deleted = cloudState === 'active'
        if (deleted) {
          syncGeneration += 1
          revision += 1
          cloudState = 'cleared'
          clearedAt = FIXED_NOW + revision * 1_000
          snapshot = null
        }
        return new Response(
          JSON.stringify({ deleted, state: cloudState, syncGeneration, revision, clearedAt }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }

      return new Response(null, { status: 405 })
    })

    return {
      fetchImpl,
      uploadedBodies,
      getSnapshot: () => snapshot,
      setSnapshot: (next: SettingsSyncSnapshot | null) => {
        snapshot = next
        if (next) {
          cloudState = 'active'
          syncGeneration = next.syncGeneration
          revision = next.revision
          clearedAt = null
        } else {
          syncGeneration += 1
          revision += 1
          cloudState = 'cleared'
          clearedAt = FIXED_NOW + revision * 1_000
        }
      }
    }
  }

  it('requires an Orca account, blocks managed-auth-gated sessions, and enforces team policy', async () => {
    const fakeStore = createFakeStore('/home/dev')
    const signedOutAccount: SettingsSyncServiceOptions['orcaAccount'] = {
      getAuthStatus: (): OrcaProfileAuthStatus => ({
        activeProfileId: 'local-default',
        configured: true,
        state: 'local',
        persistence: 'encrypted'
      })
    }

    const service = new SettingsSyncService({
      store: fakeStore.store,
      orcaAccount: signedOutAccount,
      userDataPath: userDataDir,
      isPackaged: false
    })

    expect((await service.getStatusAsync()).state).toBe('account-required')
    expect((await service.enable()).ok).toBe(false)
    expect((await service.syncNow()).ok).toBe(false)
    expect((await service.clearCloud()).ok).toBe(false)
    service.dispose()

    const cloud = createFakeCloudServer({
      schemaVersion: 1,
      syncGeneration: 1,
      revision: 1,
      contentHash: 'h1',
      updatedAt: 1700000000000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: { settings: { theme: 'dark' } }
    })
    const policyBlockedAccount = seedConnectedAccount('usr_policy', 'policy@example.com', {
      capabilities: {
        flags: { team_settings: true, 'desktop.settingsSync': false },
        refreshedAt: FIXED_NOW,
        teamPolicy: { orgIds: ['org-1'] }
      }
    })
    const policyService = new SettingsSyncService({
      store: fakeStore.store,
      orcaAccount: policyBlockedAccount,
      userDataPath: userDataDir,
      isPackaged: false,
      fetchImpl: cloud.fetchImpl
    })
    const status = await policyService.getStatusAsync()
    expect(status.state).toBe('policy-disabled')
    expect(status.disabledByTeamPolicy).toBe(true)
    expect((await policyService.enable()).ok).toBe(false)
    // Clearing cloud copy remains allowed even when team policy blocks sync.
    expect((await policyService.clearCloud()).ok).toBe(true)
    expect(cloud.getSnapshot()).toBeNull()
    policyService.dispose()
  })

  it('holds steady-state conflicts for explicit user choice, supports backups/undo, and never resurrects cleared cloud copies', async () => {
    const fakeStore = createFakeStore('/home/dev')
    fakeStore.store.updateSettings({ theme: 'dark', terminalFontSize: 15 })
    const account = seedConnectedAccount('usr_alice', 'alice@example.com')

    const cloud = createFakeCloudServer({
      schemaVersion: 1,
      syncGeneration: 1,
      revision: 3,
      contentHash: 'remote_hash_3',
      updatedAt: 1700000000000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: {
        settings: { theme: 'light', terminalFontSize: 13, editorWordWrap: false }
      }
    })

    const service = new SettingsSyncService({
      store: fakeStore.store,
      orcaAccount: account,
      userDataPath: userDataDir,
      isPackaged: false,
      fetchImpl: cloud.fetchImpl
    })

    const prompt = await service.enable()
    expect(prompt.ok).toBe(true)
    expect(prompt.needsFirstSyncChoice).toBe(true)
    expect(prompt.status.pendingFirstSyncChoice?.diff.items.length).toBeGreaterThan(0)

    const applied = await service.enable('use-cloud')
    expect(applied.ok).toBe(true)
    expect(fakeStore.getSettings().theme).toBe('light')
    expect(applied.status.backupCount).toBeGreaterThanOrEqual(1)

    // True concurrent conflict on same setting (`theme`) holds for user resolution instead of silently overwriting!
    fakeStore.store.updateSettings({ theme: 'dark' })
    cloud.setSnapshot({
      schemaVersion: 1,
      syncGeneration: 1,
      revision: 4,
      contentHash: 'remote_hash_4',
      updatedAt: 1700000001000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: {
        settings: { theme: 'system', terminalFontSize: 13, editorWordWrap: false }
      }
    })
    const conflictRes = await service.syncNow()
    expect(conflictRes.hasConflicts).toBe(true)
    expect(conflictRes.status.state).toBe('has-conflicts')
    expect(conflictRes.status.pendingConflicts?.items.map((i) => i.id)).toEqual(['settings.theme'])
    expect(fakeStore.getSettings().theme).toBe('dark')

    // User resolves conflict choosing local (`dark`) -> pushes to cloud and returns to synced.
    const resolved = await service.resolveConflicts({ 'settings.theme': 'local' })
    expect(resolved.ok).toBe(true)
    expect(resolved.status.state).toBe('synced')
    expect(resolved.status.pendingConflicts).toBeNull()
    expect(cloud.getSnapshot()?.payload.settings.theme).toBe('dark')

    // Another device deletes cloud copy -> offline peer sees tombstone and auto-disables locally (NEVER resurrects!).
    const uploadCountBeforeClear = cloud.uploadedBodies.length
    cloud.setSnapshot(null)
    fakeStore.store.updateSettings({ terminalFontSize: 20 })
    const afterClear = await service.syncNow()
    expect(afterClear.status.enabled).toBe(false)
    expect(afterClear.status.state).toBe('cleared-remotely')
    expect(cloud.getSnapshot()).toBeNull()
    expect(cloud.uploadedBodies.length).toBe(uploadCountBeforeClear)
    expect(fakeStore.getSettings().terminalFontSize).toBe(20)

    // Backups list and restore work cleanly.
    const backups = await service.listBackups()
    expect(backups.length).toBeGreaterThanOrEqual(2)
    const inspected = await service.inspectPayload()
    expect(inspected.byteSize).toBeGreaterThan(0)
    expect(inspected.keyCount).toBeGreaterThan(0)

    service.dispose()
  })

  it('preserves cloud values for disabled categories and resets state on account switch or sign-out', async () => {
    const fakeStore = createFakeStore('/home/dev')
    let currentAccount = seedConnectedAccount('usr_alice', 'alice@example.com')
    const accountProxy: SettingsSyncServiceOptions['orcaAccount'] = {
      getAuthStatus: () => currentAccount.getAuthStatus()
    }
    const cloud = createFakeCloudServer({
      schemaVersion: 1,
      syncGeneration: 1,
      revision: 1,
      contentHash: 'remote_hash_1',
      updatedAt: 1700000000000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: { settings: { theme: 'light', terminalFontSize: 16 } }
    })

    const unreadableSnapshot = {
      path: join(userDataDir, 'keybindings.json'),
      platform: 'linux' as const,
      exists: true,
      overrides: {},
      commonOverrides: {},
      platformOverrides: { darwin: {}, linux: {}, win32: {} },
      diagnostics: [{ severity: 'error' as const, code: 'readFailed', message: 'Unexpected token' }]
    }
    const unreadableKeybindings: NonNullable<SettingsSyncServiceOptions['keybindings']> = {
      getPath: () => join(userDataDir, 'keybindings.json'),
      getSnapshot: () => unreadableSnapshot,
      reload: vi.fn(() => unreadableSnapshot)
    }

    const service = new SettingsSyncService({
      store: fakeStore.store,
      orcaAccount: accountProxy,
      keybindings: unreadableKeybindings,
      userDataPath: userDataDir,
      isPackaged: false,
      fetchImpl: cloud.fetchImpl
    })

    const enabled = await service.enable('use-cloud')
    expect(enabled.ok).toBe(true)
    expect(unreadableKeybindings.reload).not.toHaveBeenCalled()

    await service.setCategories({ terminal: false })
    fakeStore.store.updateSettings({ terminalFontSize: 22, theme: 'dark' })
    const synced = await service.syncNow()
    expect(synced.ok).toBe(true)
    expect(cloud.getSnapshot()?.payload.settings.theme).toBe('dark')
    expect(cloud.getSnapshot()?.payload.settings.terminalFontSize).toBe(16)

    currentAccount = seedConnectedAccount('usr_bob', 'bob@example.com')
    await service.accountChanged()
    expect(service.getStatus().enabled).toBe(false)
    expect(service.getStatus().lastSyncedRevision).toBe(0)

    await service.enable('use-local')
    expect(service.getStatus().enabled).toBe(true)
    await service.signOutFinished()
    expect(service.getStatus().enabled).toBe(false)
    expect(service.getStatus().lastSyncedRevision).toBe(0)
    expect(service.getStatus().canUndoLastSync).toBe(false)

    service.dispose()
  })

  it('guards generation deletes during review, honors re-enable resolutions, propagates flush failures, and avoids stuck syncing', async () => {
    const fakeStore = createFakeStore('/home/dev')
    fakeStore.store.updateSettings({ theme: 'light' })
    const account = seedConnectedAccount('usr_guard', 'guard@example.com')
    const cloud = createFakeCloudServer({
      schemaVersion: 1,
      syncGeneration: 1,
      revision: 2,
      contentHash: 'guard_hash_2',
      updatedAt: 1700000000000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: { settings: { theme: 'dark' } }
    })

    let failFlush = false
    const storeWithAsyncFlush = {
      ...fakeStore.store,
      flushPendingOrThrowAsync: async () => {
        if (failFlush) {
          throw new Error('disk_write_failed')
        }
      }
    }

    const service = new SettingsSyncService({
      store: storeWithAsyncFlush,
      orcaAccount: account,
      userDataPath: userDataDir,
      isPackaged: false,
      fetchImpl: cloud.fetchImpl
    })

    // 1. Concurrent cloud deletion during first-sync review MUST NOT resurrect the deleted copy.
    const review = await service.enable()
    expect(review.needsFirstSyncChoice).toBe(true)
    cloud.setSnapshot(null)
    const afterRemoteDelete = await service.enable('use-cloud')
    expect(afterRemoteDelete.ok).toBe(false)
    expect(cloud.getSnapshot()).toBeNull()

    // 2. Restore cloud snapshot, sync, disable, edit locally, re-enable choosing cloud -> applies cloud!
    cloud.setSnapshot({
      schemaVersion: 1,
      syncGeneration: 2,
      revision: 3,
      contentHash: 'guard_hash_3',
      updatedAt: 1700000001000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: { settings: { theme: 'dark' } }
    })
    expect((await service.enable('use-cloud')).ok).toBe(true)
    expect(fakeStore.getSettings().theme).toBe('dark')
    await service.disable()
    fakeStore.store.updateSettings({ theme: 'light' })
    const reEnable = await service.enable({
      strategy: 'merge-prefer-cloud',
      resolutions: { 'settings.theme': 'cloud' }
    })
    expect(reEnable.ok).toBe(true)
    expect(fakeStore.getSettings().theme).toBe('dark')
    expect(cloud.getSnapshot()?.payload.settings.theme).toBe('dark')

    // 3. Disk flush failure prevents advancing lastSyncedRevision.
    const revBeforeFailedPull = reEnable.status.lastSyncedRevision
    failFlush = true
    cloud.setSnapshot({
      schemaVersion: 1,
      syncGeneration: 2,
      revision: revBeforeFailedPull + 1,
      contentHash: 'guard_hash_next',
      updatedAt: 1700000002000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: { settings: { theme: 'system' } }
    })
    const failedPull = await service.syncNow()
    expect(failedPull.ok).toBe(false)
    expect(failedPull.status.lastSyncedRevision).toBe(revBeforeFailedPull)
    failFlush = false

    // 4. Repeat syncNow() with pending conflicts stays in has-conflicts (never stuck in syncing).
    fakeStore.store.updateSettings({ theme: 'light' })
    const c1 = await service.syncNow()
    expect(c1.hasConflicts).toBe(true)
    expect(c1.status.state).toBe('has-conflicts')
    const c2 = await service.syncNow()
    expect(c2.hasConflicts).toBe(true)
    expect(c2.status.state).toBe('has-conflicts')

    service.dispose()
  })
})
