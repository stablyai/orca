import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  closeTestStores,
  createStore,
  makeRepo,
  readPersistedState,
  testState,
  writeDataFile
} from './persistence-test-harness'
import { initializeNewOrcaProfileState } from '../orca-profiles/storage/new-profile-state'
import { getOrcaProfileDataFile } from '../orca-profiles/profile-storage-paths'
import { sanitizeRendererSettingsUpdate } from '../ipc/settings/renderer-settings-update'
import { isWorkspaceBoardAvailable } from '../../shared/settings/workspace-board-availability'
import { getUnavailableKeybindingActionIds } from '../../shared/keybindings/keybinding-feature-gates'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const TELEMETRY_ONLY = {
  settings: {
    telemetry: { optedIn: true, existedBeforeTelemetryRelease: true, installId: 'install-1' }
  }
}

const legacyProfile = (settings: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  repos: [],
  worktreeMeta: {},
  settings,
  ui: {},
  githubCache: { pr: {}, issue: {} },
  workspaceSession: {},
  ...extra
})

async function loadedAvailability(): Promise<boolean | undefined> {
  const available = createStore().getSettings().workspaceBoardAvailable
  await closeTestStores()
  return available
}

describe('workspace board availability cohort', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-workspace-board-cohort-'))
    installFakeAppEnvironment({ getPath: () => testState.dir })
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('hides the board for a fresh profile and keeps that after it gains projects and restarts', async () => {
    const fresh = createStore()
    expect(fresh.getSettings().workspaceBoardAvailable).toBe(false)
    // Prior state added after first launch must never reclassify the profile as existing.
    fresh.addRepo(makeRepo())
    await fresh.flushAsync()
    await closeTestStores()
    expect(await loadedAvailability()).toBe(false)
    expect(await loadedAvailability()).toBe(false)
  })

  it('keeps the board for a profile saved by an older version, and keeps it across restarts', async () => {
    writeDataFile(legacyProfile({ theme: 'dark' }))
    expect(await loadedAvailability()).toBe(true)
    expect(await loadedAvailability()).toBe(true)
  })

  it('keeps the board for an upgrading profile with projects and no saved settings', async () => {
    writeDataFile(legacyProfile({}, { repos: [makeRepo()] }))
    expect(await loadedAvailability()).toBe(true)
  })

  it('treats a never-loaded telemetry-only profile as new', async () => {
    writeDataFile(TELEMETRY_ONLY)
    expect(await loadedAvailability()).toBe(false)
  })

  it('never rederives a stamped choice', async () => {
    writeDataFile(legacyProfile({ workspaceBoardAvailable: false }))
    expect(await loadedAvailability()).toBe(false)
    rmSync(testState.dir, { recursive: true, force: true })
    writeDataFile(legacyProfile({ workspaceBoardAvailable: true }))
    expect(await loadedAvailability()).toBe(true)
  })

  it('carries an existing person’s board into a profile they create, and only theirs', async () => {
    await initializeNewOrcaProfileState('from-existing', undefined, testState.dir, {
      workspaceBoardAvailable: true
    })
    await initializeNewOrcaProfileState('from-new', undefined, testState.dir, {
      workspaceBoardAvailable: false
    })
    await initializeNewOrcaProfileState('no-creator', undefined, testState.dir)
    const read = (id: string): boolean | undefined =>
      readPersistedState(getOrcaProfileDataFile(id, testState.dir), id).settings
        .workspaceBoardAvailable
    expect([read('from-existing'), read('from-new'), read('no-creator')]).toEqual([
      true,
      false,
      false
    ])
  })

  it('strips pending mobileOutcomes when seeding a new profile from existing telemetry', async () => {
    await initializeNewOrcaProfileState(
      'mobile-strip',
      {
        optedIn: true,
        installId: '07a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b',
        existedBeforeTelemetryRelease: false,
        mobileOutcomes: {
          usageDay: '2026-12-20',
          counts: { send_success: 3 },
          lastEmittedDay: '2026-12-19'
        }
      },
      testState.dir
    )
    const created = readPersistedState(
      getOrcaProfileDataFile('mobile-strip', testState.dir),
      'mobile-strip'
    )
    expect(created.settings.telemetry?.optedIn).toBe(true)
    expect(created.settings.telemetry?.installId).toBe('07a3f1b2-4c5d-4e6f-8a9b-0c1d2e3f4a5b')
    expect(created.settings.telemetry?.mobileOutcomes).toBeUndefined()
  })

  it('never accepts the stamp from a renderer update', () => {
    expect(
      sanitizeRendererSettingsUpdate({ workspaceBoardAvailable: true, theme: 'dark' })
    ).toEqual({ theme: 'dark' })
  })

  it('fails open when a settings record carries no stamp', () => {
    expect(isWorkspaceBoardAvailable(undefined)).toBe(true)
    expect(isWorkspaceBoardAvailable({})).toBe(true)
    expect(isWorkspaceBoardAvailable({ workspaceBoardAvailable: true })).toBe(true)
    expect(isWorkspaceBoardAvailable({ workspaceBoardAvailable: false })).toBe(false)
  })

  it('masks the board chord for loaded new profiles only, as main wires the keybinding service', async () => {
    // main-process-account-services passes store.getSettings() straight to this gate.
    const masked = (): boolean => {
      const ids = getUnavailableKeybindingActionIds(createStore().getSettings())
      return ids.includes('workspace.openBoard')
    }
    expect(masked()).toBe(true)
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
    writeDataFile(legacyProfile({ theme: 'dark' }))
    expect(masked()).toBe(false)
  })
})
