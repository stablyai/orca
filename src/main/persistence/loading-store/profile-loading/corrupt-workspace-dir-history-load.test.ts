import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  withPlatform,
  writeDataFile
} from '../../persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { buildKnownOrcaWorkspaceLayouts } from '#shared/worktree/visibility/ownership'
import {
  computeWorktreePath,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { handleSettingsSet } from '../../../ipc/settings/settings-set-handler'
import { buildDetectedCatalogWorktrees } from '../../../ipc/worktrees/listing/ssh-worktree-fallback'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

const heldLookups = vi.hoisted(() => new Map<string, Promise<string>>())
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    realpath: (path: string) => heldLookups.get(path) ?? actual.realpath(path)
  }
})

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))

const validLayout = { path: 'D:/old/workspaces', nestWorkspaces: true }
// JSON has no undefined; an undefined array slot is saved as null.
const corruptHistory = [
  null,
  7,
  'D:/string-entry',
  { nestWorkspaces: false },
  { path: null, nestWorkspaces: true },
  { path: 'D:/no-mode' },
  validLayout
]

function writeProfileSettings(settings: Record<string, unknown>): void {
  const defaults = getDefaultPersistedState(testState.dir)
  writeDataFile({ ...defaults, settings: { ...defaults.settings, ...settings } })
}

describe('loading a corrupt workspace directory history (#14016)', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-workspace-history-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    heldLookups.clear()
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('drops malformed entries so worktree list/ps layouts build', async () => {
    writeProfileSettings({
      workspaceDir: 'D:/orca/workspaces',
      workspaceDirHistory: corruptHistory
    })
    const settings = (await createStore()).getSettings()

    expect(settings.workspaceDirHistory).toEqual([validLayout])
    expect(buildKnownOrcaWorkspaceLayouts(settings, { path: 'D:/repos/app' })).toContainEqual(
      validLayout
    )
    expect(() =>
      buildKnownOrcaWorkspaceLayouts(settings, { path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\app' })
    ).not.toThrow()
  })

  it('never places a worktree inside the repo for a blank workspace directory (#23896)', async () => {
    const repo = { path: '/repos/app' }
    const defaultWorktreePath = join(homedir(), 'orca', 'workspaces', 'app', 'fix')
    writeProfileSettings({ workspaceDir: '', nestWorkspaces: true })
    const store = await createStore()
    const newWorktreePath = (): string =>
      computeWorktreePath('fix', repo.path, getWorktreePathSettings(repo, store.getSettings()))

    expect(newWorktreePath()).toBe(defaultWorktreePath)
    // Worktrees an older build placed under /repos/app/app keep their known layout.
    expect(buildKnownOrcaWorkspaceLayouts(store.getSettings(), repo)).toContainEqual({
      path: '/repos/app',
      nestWorkspaces: true
    })

    store.updateSettings({ workspaceDir: '/srv/worktrees' })
    store.updateSettings({ workspaceDir: ' \t' })
    expect(newWorktreePath()).toBe(defaultWorktreePath)
  })

  it('refuses to save a workspace directory that a Windows update deletes (#92051)', async () => {
    const store = await createStore()
    const app = getAppEnvironment()
    vi.spyOn(app, 'isPackaged').mockReturnValue(true)
    vi.spyOn(app, 'getAppPath').mockReturnValue('C:/Program Files/Orca/resources/app.asar')
    const save = (workspaceDir: string) =>
      handleSettingsSet(store, undefined, { sender: { id: 1 } }, { workspaceDir })
    await withPlatform('win32', async () => {
      await save('C:/Program Files/Orca Projects')
      const { workspaceDirHistory } = store.getSettings()
      for (const refused of [
        'c:/PROGRAM FILES/Orca/',
        'C:/Program Files/tmp/../Orca/work',
        'C:/Program Files/Orca /work.',
        '\\\\?\\C:\\Program Files\\Orca\\work'
      ]) {
        await expect(save(refused)).rejects.toThrow('workspace_directory_inside_installation')
      }
      expect(store.getSettings().workspaceDir).toBe('C:/Program Files/Orca Projects')
      expect(store.getSettings().workspaceDirHistory).toEqual(workspaceDirHistory)

      const holdLookup = (path: string) => {
        const { promise, resolve } = Promise.withResolvers<string>()
        heldLookups.set(path, promise)
        return () => resolve(path)
      }
      const releaseOlder = holdLookup('Z:\\older')
      const older = save('Z:/older')
      await save('D:/newer')
      releaseOlder()
      await older
      expect(store.getSettings().workspaceDir).toBe('D:/newer')

      const releaseValid = holdLookup('Z:\\valid')
      const valid = save('Z:/valid')
      await expect(save('C:/Program Files/Orca')).rejects.toThrow(
        'workspace_directory_inside_installation'
      )
      releaseValid()
      await valid
      expect(store.getSettings().workspaceDir).toBe('Z:/valid')
    })
  })

  it('keeps only the in-repo worktrees a blank workspace directory placed visible (#23896)', async () => {
    const repo = makeRepo({
      path: '/repos/app',
      externalWorktreeVisibility: 'hide',
      externalWorktreeVisibilityLegacy: true
    })
    const worktreeAt = (path: string) => ({
      path,
      head: 'abc',
      branch: 'refs/heads/fix',
      isBare: false,
      isMainWorktree: false
    })
    writeProfileSettings({ workspaceDir: '', nestWorkspaces: true })

    for (let load = 0; load < 3; load += 1) {
      const store = await createStore()
      expect(store.getSettings().workspaceDirHistory).toEqual([{ path: '', nestWorkspaces: true }])
      const listed = buildDetectedCatalogWorktrees(
        store,
        repo,
        ['/repos/app/app/fix', '/repos/app/.worktrees/fix', '/elsewhere/fix'].map(worktreeAt),
        { persist: false }
      )
      expect(listed.map(({ ownership, visible }) => ({ ownership, visible }))).toEqual([
        { ownership: 'unknown-legacy', visible: true },
        { ownership: 'external', visible: false },
        { ownership: 'external', visible: false }
      ])
      // The first pass saves the repair, so later loads read the default path back.
      store.updateSettings({ nestWorkspaces: true })
      store.flush()
      await closeTestStores()
    }
  })
})
