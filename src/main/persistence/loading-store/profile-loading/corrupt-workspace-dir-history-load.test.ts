import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../persistence-test-harness'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { rmSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { getDefaultPersistedState } from '../../../../shared/orca-profiles/constants'
import { buildKnownOrcaWorkspaceLayouts } from '../../../../shared/worktree/visibility/ownership'
import {
  computeWorktreePath,
  getWorktreePathSettings
} from '../../../ipc/worktrees/paths/worktree-logic'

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

  it('keeps the repaired workspace directory spelling in the cleaned history', async () => {
    writeProfileSettings({
      workspaceDir: '  /srv/orca-workspaces',
      nestWorkspaces: false,
      workspaceDirHistory: corruptHistory
    })
    const settings = (await createStore()).getSettings()

    expect(settings.workspaceDir).toBe('/srv/orca-workspaces')
    expect(settings.workspaceDirHistory).toEqual([
      validLayout,
      { path: '  /srv/orca-workspaces', nestWorkspaces: false }
    ])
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
})
