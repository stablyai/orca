import {
  closeTestStores,
  createStore,
  makeRepo,
  testState,
  withPlatform
} from '../persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type * as NewDefaultModule from '../../wsl/filesystem/wsl-drive-project-new-default'
import type { DriveLetterKind } from '../../wsl/filesystem/drive-letter-kinds'
import { getLocalWorktreeScanGeneration } from '../../workspaces/catalog/local-worktree-scan-generation'
import { prepareLocalWorktreeRootForRepo } from '../../workspaces/creation/worktree-root-preparation'

type HeldLookup = {
  answer: DriveLetterKind | null
  classifiedAt: number
  release: (() => void) | null
}
const drives = vi.hoisted((): HeldLookup => ({
  answer: { letter: 'D', share: null },
  classifiedAt: 0,
  release: null
}))

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))
vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))
// Windows' answer for the letter; held until the test releases it, as a slow PowerShell run would be.
vi.mock('../../wsl/filesystem/drive-letter-kinds', () => ({
  classifyDriveLetters: async () => {
    await new Promise<void>((resolve) => {
      drives.release = resolve
    })
    // Classified now, after the lookup started, whatever its clock read.
    drives.classifiedAt = Number.MAX_SAFE_INTEGER
    return drives.answer ? [drives.answer] : []
  },
  driveLetterClassifiedAt: () => drives.classifiedAt,
  driveLetterBackoffRemainingMs: () => 0
}))
// Root preparation would compute and mkdir a real root; this test only needs to see when it starts.
vi.mock('../../ipc/worktrees/paths/worktree-logic', () => ({
  computeWorkspaceRootAsync: vi.fn(async () => {
    throw new Error('not prepared in this test')
  }),
  getWorktreePathSettings: vi.fn(() => ({}))
}))
// The test host can't read a `D:\` checkout or ship server files; everything else is addRepo's own path.
vi.mock('../../wsl/filesystem/wsl-drive-project-new-default', async (importOriginal) => {
  const actual = await importOriginal<typeof NewDefaultModule>()
  const { knownDriveLocality } =
    await import('../../wsl/filesystem/wsl-drive-project-drive-locality')
  return {
    ...actual,
    applyNewWindowsDriveProjectDefault: (
      ...[readState, repo, onLaterPin]: Parameters<typeof actual.applyNewWindowsDriveProjectDefault>
    ) =>
      actual.applyNewWindowsDriveProjectDefault(readState, repo, onLaterPin, {
        platform: 'win32',
        readWorktreeLinks: () => [],
        driveLocality: knownDriveLocality,
        wslHostsTakeNewWork: () => true
      })
  }
})

const UBUNTU = { kind: 'wsl', distro: 'Ubuntu' } as const
const D_REPO = makeRepo({ id: 'd-repo', path: 'D:\\code\\x' })

async function addOnWslDefault() {
  const store = createStore()
  store.updateSettings({ localWindowsRuntimeDefault: UBUNTU })
  const broadcasts: unknown[] = []
  store.onSettingsChanged((updates) => broadcasts.push(updates))
  await withPlatform('win32', async () => store.addRepo(D_REPO))
  const project = () => store.getProjects().find((entry) => entry.sourceRepoIds.includes(D_REPO.id))
  return { store, broadcasts, project }
}

async function answerLookup(): Promise<void> {
  await vi.waitFor(() => expect(drives.release).not.toBeNull())
  drives.release?.()
  drives.release = null
}

describe('a new project on a drive other than C: under a WSL default', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-wsl-new-drive-'))
    drives.answer = { letter: 'D', share: null }
    drives.release = null
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('is pinned once Windows answers, re-routing its worktrees, and root preparation waits for it', async () => {
    const { store, broadcasts, project } = await addOnWslDefault()
    const generationAtAdd = getLocalWorktreeScanGeneration(D_REPO.id)
    expect(project()?.localWindowsRuntimePreference).toBeUndefined()

    let prepared = false
    const preparation = prepareLocalWorktreeRootForRepo(store, D_REPO).then(() => {
      prepared = true
    })
    await Promise.resolve()
    expect(prepared).toBe(false)

    await answerLookup()
    await preparation
    expect(project()?.localWindowsRuntimePreference).toEqual({ kind: 'windows-host' })
    // The live route caches by this generation; without the bump the worktree list stays on WSL.
    expect(getLocalWorktreeScanGeneration(D_REPO.id)).toBeGreaterThan(generationAtAdd)
    expect(broadcasts).toContainEqual({ wslRuntimeRetiredNoticeRepoIds: [D_REPO.id] })
  })

  it('a drive mapped into WSL keeps the WSL default, with no notice and no re-route', async () => {
    drives.answer = { letter: 'D', share: '\\\\wsl.localhost\\Ubuntu' }
    const { store, broadcasts, project } = await addOnWslDefault()
    const generationAtAdd = getLocalWorktreeScanGeneration(D_REPO.id)
    const preparation = prepareLocalWorktreeRootForRepo(store, D_REPO)
    await answerLookup()
    await preparation
    expect(project()?.localWindowsRuntimePreference).toBeUndefined()
    expect(getLocalWorktreeScanGeneration(D_REPO.id)).toBe(generationAtAdd)
    expect(broadcasts).toEqual([])
  })

  it('a project removed during the lookup is not pinned or queued', async () => {
    const { store, broadcasts } = await addOnWslDefault()
    store.removeProjectForHost({ id: D_REPO.id, executionHostId: 'local' })
    await answerLookup()
    await prepareLocalWorktreeRootForRepo(store, D_REPO)
    expect(store.getSettings().wslRuntimeRetiredNoticeRepoIds ?? []).toEqual([])
    expect(broadcasts).not.toContainEqual({ wslRuntimeRetiredNoticeRepoIds: [D_REPO.id] })
  })
})
