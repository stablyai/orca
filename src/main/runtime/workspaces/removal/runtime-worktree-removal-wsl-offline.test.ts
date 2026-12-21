// CLI and runtime removals of a workspace inside an offline distro refuse before reading its files (E9).
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  noteWslBridgeOffline,
  resetWslBridgeOfflineForTests,
  setWslBridgeOfflineProjectRoots,
  WslBridgeOfflineError
} from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeWorktreeRemovalTarget } from '../catalog/runtime-worktree-selection'
import { captureCheckoutGuardForRemovalTarget } from './runtime-worktree-removal-target'

const MIRRORED = '\\\\wsl.localhost\\Ubuntu\\home\\me\\orca\\workspaces\\web-feature'
const repo: Repo = {
  id: 'web',
  path: 'C:\\src\\web',
  displayName: 'web',
  badgeColor: '',
  addedAt: 0
}
const target: RuntimeWorktreeRemovalTarget = {
  id: `web::${MIRRORED}`,
  repoId: 'web',
  path: MIRRORED,
  owner: { kind: 'resolved', repo, ownerCount: 1 }
}
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  noteWslBridgeOffline(true)
  setWslBridgeOfflineProjectRoots(() => [{ path: MIRRORED, driveProject: true }])
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  resetWslBridgeOfflineForTests()
})

it('refuses before the removal target guard reads the checkout marker', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every member read throws, so the test fails if one is used.
  const untouched = new Proxy(
    {},
    {
      get: () => {
        throw new Error('read past the offline refusal')
      }
    }
  ) as RuntimeStore
  await expect(captureCheckoutGuardForRemovalTarget(untouched, target)).rejects.toBeInstanceOf(
    WslBridgeOfflineError
  )
})

it('refuses a forced removal of an already resolved target, as archive and cleanup pass it', async () => {
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined)
    })
  )
  await expect(
    runtime.removeManagedWorktree(`id:${target.id}`, { force: true, resolvedTarget: target })
  ).rejects.toBeInstanceOf(WslBridgeOfflineError)
})

it('lets a plain folder workspace of an offline WSL folder project go on to its removal', async () => {
  const folderRepo: Repo = { ...repo, id: 'notes', path: MIRRORED, kind: 'folder' }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [folderRepo],
      getRepo: (id) => (id === folderRepo.id ? folderRepo : undefined)
    })
  )
  const draft = `${MIRRORED}\\draft`
  const outcome = await runtime
    .removeManagedWorktree(`id:notes::${draft}`, {
      force: true,
      resolvedTarget: {
        id: `notes::${draft}`,
        repoId: 'notes',
        path: draft,
        owner: { kind: 'resolved', repo: folderRepo, ownerCount: 1 }
      }
    })
    .catch((error: unknown) => error)
  expect(outcome).not.toBeInstanceOf(WslBridgeOfflineError)
})
