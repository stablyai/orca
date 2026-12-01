import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ProfileStateStoreFactoryOptions } from '../../persistence/profile-state/startup/profile-state-store-factory'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { makeSwappableStore } from '../../persistence/loading-store/store-swap'
import * as index from '../../orca-profiles/profile-index-store'
import {
  initOrcaProfilePaths,
  getOrcaProfileDataFile
} from '../../orca-profiles/profile-storage-paths'
import {
  setMigrationUnsupportedPty,
  clearMigrationUnsupportedPty,
  getMigrationUnsupportedPtySnapshot
} from '../../agent-hooks/observations/migration-unsupported-pty-state'
import { mainProcessState } from '../main-process-state'
import { swapActiveProfile } from './swap-active-profile'
import * as profileOperations from '../../persistence/loading-store/profile-operation-admission'
const connector = vi.hoisted(() => ({ resume: vi.fn() }))
const profileWindow = vi.hoisted(() => ({ visible: false, send: vi.fn(), reload: vi.fn() }))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () =>
      profileWindow.visible
        ? [
            {
              webContents: {
                id: 7,
                isDestroyed: () => false,
                send: profileWindow.send,
                reload: profileWindow.reload,
                once: vi.fn()
              }
            }
          ]
        : []
  }
}))
vi.mock('./profile-ui-windows', () => ({
  getProfileUIWindows: () =>
    profileWindow.visible
      ? [
          {
            webContents: {
              isDestroyed: () => false,
              send: profileWindow.send,
              reload: profileWindow.reload,
              once: vi.fn()
            }
          }
        ]
      : []
}))
vi.mock('../main-process-state', () => ({
  mainProcessState: {
    store: null,
    activeOrcaProfile: null,
    isServeMode: false,
    isQuitting: false,
    core: {}
  }
}))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: (options: ProfileStateStoreFactoryOptions) => ({
    store: createSqliteTestStore(Store, options)
  })
}))
vi.mock('../cloud-startup/main-process-connector-startup', () => ({
  pauseMainProcessConnectorForProfileSwitch: async () => connector.resume
}))
vi.mock('./profile-native-state', () => ({ prepareProfileNativeState: async () => () => {} }))
vi.mock('../../network/proxy-settings', () => ({ applyElectronProxySettings: async () => {} }))

let directory = ''
let outgoing: Store
let destination = ''

function initializeFixture(): void {
  connector.resume.mockReset()
  profileWindow.visible = false
  profileWindow.send.mockReset()
  profileWindow.reload.mockReset()
  mainProcessState.isQuitting = false
  directory = mkdtempSync(join(tmpdir(), 'orca-profile-swap-'))
  installFakeAppEnvironment({ getPath: () => directory })
  initOrcaProfilePaths()
  const active = index.ensureActiveOrcaProfile(directory)
  outgoing = createSqliteTestStore(Store, {
    profileId: active.profile.id,
    dataFile: active.dataFile
  })
  mainProcessState.store = makeSwappableStore(outgoing)
  mainProcessState.activeOrcaProfile = active
  destination = index.createLocalOrcaProfile({ name: 'B' }, directory).profile.id
}

beforeAll(async () => {
  initializeFixture()
  await closeTestStores()
  rmSync(directory, { recursive: true, force: true })
})

beforeEach(initializeFixture)

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  clearMigrationUnsupportedPty('failed-destination')
  rmSync(directory, { recursive: true, force: true })
})

describe('profile swap persistence cutover', () => {
  it('aborts a failed final flush before committing the index and keeps outgoing writes durable', async () => {
    const original = outgoing.flushPendingOrThrowAsync.bind(outgoing)
    let flushes = 0
    vi.spyOn(outgoing, 'flushPendingOrThrowAsync').mockImplementation(async (...args) => {
      flushes++
      if (flushes === 2) {
        expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
        throw new Error('forced outgoing flush failure')
      }
      await original(...args)
    })
    await expect(
      swapActiveProfile(destination, {
        onBeforeSwap: () => {
          outgoing.updateUI({ activeView: 'settings' })
        }
      })
    ).rejects.toThrow('forced outgoing flush failure')
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    expect(mainProcessState.store?.getProfileStorageDirectory()).toBe(
      join(directory, 'profiles', 'local-default')
    )
    expect(mainProcessState.activeOrcaProfile?.profile.id).toBe('local-default')
    outgoing.updateUI({ activeView: 'terminal' })
    await original()
    const reopened = createSqliteTestStore(Store, {
      profileId: 'local-default',
      dataFile: getOrcaProfileDataFile('local-default', directory)
    })
    expect(reopened.getUI().activeView).toBe('terminal')
    await reopened.freezeWritesAsync()
  })

  it('keeps outgoing global persistence bindings when the index commit fails', async () => {
    vi.spyOn(index, 'setActiveOrcaProfile').mockImplementation(() => {
      throw new Error('index commit refused')
    })
    await expect(swapActiveProfile(destination)).rejects.toThrow('index commit refused')
    setMigrationUnsupportedPty({
      ptyId: 'failed-destination',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 1
    })
    await outgoing.flushPendingOrThrowAsync()
    const saved: { migrationUnsupportedPtyEntries: { ptyId: string }[] } = JSON.parse(
      outgoing.prepareProfileStateExport().json
    )
    expect(saved.migrationUnsupportedPtyEntries.map((entry) => entry.ptyId)).toContain(
      'failed-destination'
    )
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    expect(mainProcessState.store?.getProfileStorageDirectory()).toBe(
      join(directory, 'profiles', 'local-default')
    )
  })

  it('refuses cutover when a mutation arrives after the maintenance snapshot', async () => {
    const begin = outgoing.beginProfileMaintenance.bind(outgoing)
    vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation(async (...args) => {
      const maintenance = await begin(...args)
      setMigrationUnsupportedPty({
        ptyId: 'failed-destination',
        reason: 'legacy-numeric-pane-key',
        source: 'local',
        updatedAt: 9
      })
      return maintenance
    })
    await expect(swapActiveProfile(destination)).rejects.toThrow(
      'orca_profile_changed_during_cutover'
    )
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    await outgoing.flushPendingOrThrowAsync()
    const saved = JSON.parse(outgoing.prepareProfileStateExport().json)
    expect(saved.migrationUnsupportedPtyEntries).toContainEqual(
      expect.objectContaining({ ptyId: 'failed-destination', updatedAt: 9 })
    )
  })

  it('resumes durable outgoing writes when a quit started during maintenance is vetoed', async () => {
    const begin = outgoing.beginProfileMaintenance.bind(outgoing)
    vi.spyOn(outgoing, 'beginProfileMaintenance').mockImplementation(async (...args) => {
      const maintenance = await begin(...args)
      mainProcessState.isQuitting = true
      return maintenance
    })
    await expect(swapActiveProfile(destination)).rejects.toThrow('orca_profile_switch_quitting')
    expect(index.getOrcaProfileListState(directory).activeProfileId).toBe('local-default')
    mainProcessState.isQuitting = false
    outgoing.updateUI({ activeView: 'settings' })
    await outgoing.flushPendingOrThrowAsync()
    const reopened = createSqliteTestStore(Store, {
      profileId: 'local-default',
      dataFile: getOrcaProfileDataFile('local-default', directory)
    })
    expect(reopened.getUI().activeView).toBe('settings')
    await reopened.freezeWritesAsync()
  })

  it('drains an admitted asynchronous mutation into A before publishing B', async () => {
    const live = mainProcessState.store!
    const { promise: ready, resolve: finish } = Promise.withResolvers<void>()
    const mutation = profileOperations.runProfileOperation(async () => {
      await ready
      live.updateUI({ activeView: 'settings' })
    })
    const pause = profileOperations.pauseProfileOperations
    vi.spyOn(profileOperations, 'pauseProfileOperations').mockImplementation(() => {
      const barrier = pause()
      finish()
      return barrier
    })
    await swapActiveProfile(destination)
    finish()
    await mutation
    const reopened = createSqliteTestStore(Store, {
      profileId: 'local-default',
      dataFile: getOrcaProfileDataFile('local-default', directory)
    })
    expect(reopened.getUI().activeView).toBe('settings')
    expect(live.getUI().activeView).not.toBe('settings')
    await reopened.freezeWritesAsync()
  })

  it('replaces pane identity registries instead of persisting the outgoing profile into the destination', async () => {
    setMigrationUnsupportedPty({
      ptyId: 'failed-destination',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 3
    })
    await expect(swapActiveProfile(destination)).resolves.toBeUndefined()
    expect(getMigrationUnsupportedPtySnapshot()).toEqual([])
    setMigrationUnsupportedPty({
      ptyId: 'only-b',
      reason: 'legacy-numeric-pane-key',
      source: 'local',
      updatedAt: 4
    })
    try {
      const saved = JSON.parse(mainProcessState.store!.prepareProfileStateExport().json)
      expect(
        saved.migrationUnsupportedPtyEntries.map((entry: { ptyId: string }) => entry.ptyId)
      ).toEqual(['only-b'])
    } finally {
      clearMigrationUnsupportedPty('only-b')
    }
  })
})

it('reloads every window onto the committed profile even when connector resumption throws', async () => {
  connector.resume.mockImplementation(() => {
    profileWindow.visible = true
    throw new Error('connector resume failed after commit')
  })
  await expect(swapActiveProfile(destination)).resolves.toBeUndefined()
  expect(index.getOrcaProfileListState(directory).activeProfileId).toBe(destination)
  expect(mainProcessState.store?.getProfileId()).toBe(destination)
  expect(profileWindow.send).toHaveBeenCalledWith('orcaProfiles:switched', true)
})
