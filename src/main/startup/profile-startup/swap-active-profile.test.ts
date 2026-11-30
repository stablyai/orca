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
  clearMigrationUnsupportedPty
} from '../../agent-hooks/observations/migration-unsupported-pty-state'
import { mainProcessState } from '../main-process-state'
import { swapActiveProfile } from './swap-active-profile'
const connector = vi.hoisted(() => ({ resume: vi.fn() }))
const profileWindow = vi.hoisted(() => ({ visible: false, send: vi.fn() }))

vi.mock('electron', () => ({
  BrowserWindow: {
    getAllWindows: () =>
      profileWindow.visible
        ? [{ webContents: { id: 7, isDestroyed: () => false, send: profileWindow.send } }]
        : []
  }
}))
vi.mock('../main-process-state', () => ({
  mainProcessState: { store: null, activeOrcaProfile: null, isServeMode: false, core: {} }
}))
vi.mock('../../persistence/profile-state/startup/profile-state-startup-authority', () => ({
  createProfileStateStoreForStartup: (options: ProfileStateStoreFactoryOptions) => ({
    store: createSqliteTestStore(Store, options)
  })
}))
vi.mock('../cloud-startup/main-process-connector-startup', () => ({
  pauseMainProcessConnectorForProfileSwitch: async () => connector.resume
}))
vi.mock('./profile-native-state', () => ({ applyProfileNativeState: async () => {} }))

let directory = ''
let outgoing: Store
let destination = ''

function initializeFixture(): void {
  connector.resume.mockReset()
  profileWindow.visible = false
  profileWindow.send.mockReset()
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
