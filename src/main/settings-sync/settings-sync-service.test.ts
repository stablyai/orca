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
import type { SettingsSyncSnapshot } from '../../shared/settings-sync/settings-sync-types'

function createFakeStore(initialHome: string): {
  store: SettingsSyncServiceOptions['store']
  getSettings: () => GlobalSettings
  getUI: () => PersistedUIState
  triggerWritten: (domains?: string[]) => void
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

  return {
    store,
    getSettings: () => settings,
    getUI: () => ui,
    triggerWritten: (domains?: string[]) => {
      for (const listener of listeners) {
        listener(domains)
      }
    }
  }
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
      linkedAt: Date.now()
    }
    linkOrcaProfileToCloud(active.profile.id, cloud, userDataDir)
    signInCloudSession(active.profile.id, userDataDir, {
      accessToken: `access_${userId}`,
      refreshToken: `refresh_${userId}`,
      expiresAt: Date.now() + 10 * 60_000,
      capabilities: { flags: {}, refreshedAt: Date.now() },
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
    return {
      getAuthStatus: () => authStatus
    }
  }

  function createFakeCloudServer(initial: SettingsSyncSnapshot | null = null) {
    let snapshot = initial
    const uploadedBodies: {
      expectedRevision: number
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
        const etag = snapshot
          ? `"rev-${snapshot.revision}-${snapshot.contentHash.slice(0, 16)}"`
          : '"empty"'
        if (headers.get('if-none-match') === etag) {
          return new Response(null, { status: 304, headers: { etag } })
        }
        return new Response(
          JSON.stringify({
            exists: snapshot !== null,
            revision: snapshot?.revision ?? 0,
            snapshot
          }),
          { status: 200, headers: { 'content-type': 'application/json', etag } }
        )
      }

      if (method === 'PUT') {
        const body: {
          expectedRevision: number
          machineLabel: string | null
          platform: 'darwin' | 'win32' | 'linux' | 'other' | null
          payload: SettingsSyncSnapshot['payload']
        } = JSON.parse(String(init?.body))
        uploadedBodies.push(body)
        const currentRev = snapshot?.revision ?? 0
        if (body.expectedRevision !== currentRev) {
          return new Response(
            JSON.stringify({
              error: 'revision_conflict',
              revision: currentRev,
              snapshot
            }),
            { status: 409, headers: { 'content-type': 'application/json' } }
          )
        }
        snapshot = {
          schemaVersion: 1,
          revision: currentRev + 1,
          contentHash: `hash_${currentRev + 1}_${JSON.stringify(body.payload).length}`,
          updatedAt: Date.now(),
          updatedBy: { machineLabel: body.machineLabel, platform: body.platform },
          payload: body.payload
        }
        const etag = `"rev-${snapshot.revision}-${snapshot.contentHash.slice(0, 16)}"`
        return new Response(
          JSON.stringify({ exists: true, revision: snapshot.revision, unchanged: false, snapshot }),
          { status: 200, headers: { 'content-type': 'application/json', etag } }
        )
      }

      if (method === 'DELETE') {
        const deleted = snapshot !== null
        snapshot = null
        return new Response(JSON.stringify({ deleted }), {
          status: 200,
          headers: { 'content-type': 'application/json', etag: '"empty"' }
        })
      }

      return new Response(null, { status: 405 })
    })

    return {
      fetchImpl,
      uploadedBodies,
      getSnapshot: () => snapshot,
      setSnapshot: (next: SettingsSyncSnapshot | null) => {
        snapshot = next
      }
    }
  }

  it('requires an Orca account and blocks managed-auth-gated sessions', async () => {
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

    const blockedAccount = seedConnectedAccount('usr_blocked', 'blocked@example.com', {
      managedGate: {
        managed: true,
        blocked: true,
        reason: 'org-mismatch',
        offlineGraceHours: 24,
        source: 'macos-mdm'
      }
    })
    const blockedService = new SettingsSyncService({
      store: fakeStore.store,
      orcaAccount: blockedAccount,
      userDataPath: userDataDir,
      isPackaged: false
    })
    expect((await blockedService.getStatusAsync()).state).toBe('account-required')
    expect((await blockedService.enable()).ok).toBe(false)
    blockedService.dispose()
  })

  it('prompts on first-sync conflict, supports merge/undo, resolves 409 conflicts, never uploads machineLabel, and clears cloud safely', async () => {
    const fakeStore = createFakeStore('/home/dev')
    fakeStore.store.updateSettings({ theme: 'dark', terminalFontSize: 15 })
    const account = seedConnectedAccount('usr_alice', 'alice@example.com')

    const cloud = createFakeCloudServer({
      schemaVersion: 1,
      revision: 3,
      contentHash: 'remote_hash_3',
      updatedAt: 1700000000000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: {
        settings: {
          theme: 'light',
          terminalFontSize: 13,
          editorWordWrap: false
        }
      }
    })

    const service = new SettingsSyncService({
      store: fakeStore.store,
      orcaAccount: account,
      userDataPath: userDataDir,
      isPackaged: false,
      fetchImpl: cloud.fetchImpl
    })

    // First enable with existing differing cloud data asks user to choose strategy.
    const prompt = await service.enable()
    expect(prompt.ok).toBe(true)
    expect(prompt.needsFirstSyncChoice).toBe(true)
    expect(prompt.status.pendingFirstSyncChoice?.diff.totalDifferences).toBeGreaterThan(0)
    expect(fakeStore.getSettings().theme).toBe('dark')

    // Resolve with use-cloud: applies cloud settings and records undo backup.
    const applied = await service.enable('use-cloud')
    expect(applied.ok).toBe(true)
    expect(fakeStore.getSettings().theme).toBe('light')
    expect(fakeStore.getSettings().editorWordWrap).toBe(false)
    expect(applied.status.enabled).toBe(true)
    expect(applied.status.canUndoLastSync).toBe(true)

    // Simulate concurrent remote edit while local also edits a different setting.
    fakeStore.store.updateSettings({ terminalFontSize: 18 })
    cloud.setSnapshot({
      schemaVersion: 1,
      revision: 4,
      contentHash: 'remote_hash_4',
      updatedAt: 1700000001000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: {
        settings: {
          theme: 'light',
          terminalFontSize: 13,
          editorWordWrap: false,
          editorMinimapEnabled: true
        }
      }
    })

    const synced = await service.syncNow()
    expect(synced.ok).toBe(true)
    expect(fakeStore.getSettings().terminalFontSize).toBe(18)
    expect(fakeStore.getSettings().editorMinimapEnabled).toBe(true)
    expect(cloud.getSnapshot()?.revision).toBe(5)
    expect(cloud.getSnapshot()?.payload.settings.terminalFontSize).toBe(18)
    expect(cloud.getSnapshot()?.payload.settings.editorMinimapEnabled).toBe(true)
    expect(cloud.uploadedBodies.every((body) => body.machineLabel === null)).toBe(true)

    // Undo restores pre-pull local settings and pauses sync on this device.
    const undone = await service.undoLastSync()
    expect(undone.ok).toBe(true)
    expect(undone.status.enabled).toBe(false)
    expect(undone.status.canUndoLastSync).toBe(false)

    // Re-enable with use-local drops remote-only keys instead of reviving them.
    cloud.setSnapshot({
      schemaVersion: 1,
      revision: 6,
      contentHash: 'remote_hash_6',
      updatedAt: 1700000002000,
      updatedBy: { machineLabel: null, platform: 'linux' },
      payload: {
        settings: {
          theme: 'dark',
          editorFontSize: 16
        }
      }
    })
    const useLocal = await service.enable('use-local')
    expect(useLocal.ok).toBe(true)
    expect(cloud.getSnapshot()?.payload.settings.editorFontSize).toBe(
      fakeStore.getSettings().editorFontSize
    )

    // Clear cloud: deletes remote snapshot without wiping local settings.
    const cleared = await service.clearCloud()
    expect(cleared.ok).toBe(true)
    expect(cleared.status.enabled).toBe(false)
    expect(cloud.getSnapshot()).toBeNull()
    expect(fakeStore.getSettings().terminalFontSize).toBe(18)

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
      revision: 1,
      contentHash: 'remote_hash_1',
      updatedAt: 1700000000000,
      updatedBy: { machineLabel: null, platform: 'darwin' },
      payload: {
        settings: {
          theme: 'light',
          terminalFontSize: 16
        }
      }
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

    // Disable terminal category, change local terminalFontSize, and sync: cloud keeps 16.
    await service.setCategories({ terminal: false })
    fakeStore.store.updateSettings({ terminalFontSize: 22, theme: 'dark' })
    const synced = await service.syncNow()
    expect(synced.ok).toBe(true)
    expect(cloud.getSnapshot()?.payload.settings.theme).toBe('dark')
    expect(cloud.getSnapshot()?.payload.settings.terminalFontSize).toBe(16)

    // Switch profile link to a different Orca user.
    currentAccount = seedConnectedAccount('usr_bob', 'bob@example.com')
    await service.accountChanged()
    expect(service.getStatus().enabled).toBe(false)
    expect(service.getStatus().lastSyncedRevision).toBe(0)

    // Re-enable for Bob and verify signOutFinished clears state cleanly.
    await service.enable('use-local')
    expect(service.getStatus().enabled).toBe(true)
    await service.signOutFinished()
    expect(service.getStatus().enabled).toBe(false)
    expect(service.getStatus().lastSyncedRevision).toBe(0)
    expect(service.getStatus().canUndoLastSync).toBe(false)

    service.dispose()
  })
})
