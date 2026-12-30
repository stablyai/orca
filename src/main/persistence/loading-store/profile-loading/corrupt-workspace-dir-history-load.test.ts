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
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { buildKnownOrcaWorkspaceLayouts } from '#shared/worktree/visibility/ownership'
import {
  computeWorktreePath,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { buildDetectedCatalogWorktrees } from '../../../ipc/worktrees/listing/ssh-worktree-fallback'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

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

  it('keeps worktrees outside the installation that a Windows update replaces', async () => {
    const store = await createStore()
    const app = getAppEnvironment()
    vi.spyOn(app, 'isPackaged').mockReturnValue(true)
    vi.spyOn(app, 'getAppPath').mockReturnValue('C:/Program Files/Orca/resources/app.asar')
    await withPlatform('win32', async () => {
      const previous = store.updateSettings({ workspaceDir: 'C:/Program Files/Orca Projects' })
      for (const workspaceDir of [
        'c:/PROGRAM FILES/Orca/',
        'C:/Program Files/tmp/../Orca/work',
        'C:/Program Files/Orca.',
        'C:/Program Files/Orca /work',
        '\\\\?\\C:\\Program Files\\Orca\\work'
      ]) {
        expect(() => store.updateSettings({ workspaceDir })).toThrow(/installation folder/)
      }
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue('C:\\projects')
      try {
        for (const workspaceDir of ['\\Program Files\\Orca', '/Program Files/Orca/work']) {
          expect(() => store.updateSettings({ workspaceDir })).toThrow(/installation folder/)
        }
      } finally {
        cwd.mockRestore()
      }
      expect(store.getSettings().workspaceDir).toBe('C:/Program Files/Orca Projects')
      expect(store.getSettings().workspaceDirHistory).toEqual(previous.workspaceDirHistory)
      const literal = '\\\\?\\C:\\Program Files\\Orca.'
      expect(store.updateSettings({ workspaceDir: literal }).workspaceDir).toBe(literal)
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
