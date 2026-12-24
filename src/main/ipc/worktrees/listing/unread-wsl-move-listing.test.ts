import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Store } from '../../../persistence/loading-store/store'

const { readTranslatedWorktreeGraph } = vi.hoisted(() => ({
  readTranslatedWorktreeGraph: vi.fn()
}))

vi.mock('../../../git/worktrees/catalog/worktree-list-reader', () => ({
  readTranslatedWorktreeGraph
}))
// Fixture paths do not exist; the admin fingerprint would only time out against them.
vi.mock('../../../runtime/workspaces/catalog/repo-worktree-admin-fingerprint', () => ({
  createLocalAdminFingerprintVerifier: () => undefined
}))

import { seedRecordedWslMove } from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { loadWslMoveFence } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'
import { installWslMappedDriveChecks } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  rememberWslMappedDriveFailure,
  rememberWslMappedDriveRead
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { ensureAuthorizedRootsCache } from '../removal/registered-worktree-roots-cache'
import { listDetectedWorktreesForCapturedRepo } from './detected-provider-listing'

let cleanup = (): void => {}
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

it('scans a project on an unnamed drive only once Windows says it is local, while a move record is unreadable', async () => {
  const seeded = await seedRecordedWslMove()
  cleanup = seeded.cleanup
  writeFileSync(join(seeded.userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
  loadWslMoveFence(seeded.userDataPath)
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  rememberWslMappedDriveFailure('Q', 1)
  let answer = (): void => {}
  const nothing = async (): Promise<void> => {}
  installWslMappedDriveChecks({
    recheckInBackground: () => {},
    confirmWslLetter: nothing,
    recheckWslLetterInBackground: () => {},
    reverify: async () => answer(),
    refreshForUserAct: nothing
  })
  const repo: Repo = {
    id: 'other',
    path: 'Q:\\repo',
    displayName: 'other',
    badgeColor: 'blue',
    addedAt: 0,
    kind: 'git'
  }
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    getAllWorktreeMeta: () => ({}),
    getProjectHostSetups: () => []
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the listing reads repos and worktree meta, which this store fake serves.
  const desktopStore = store as unknown as Store
  readTranslatedWorktreeGraph.mockRejectedValue(new Error('scanned'))

  const held = await listDetectedWorktreesForCapturedRepo(desktopStore, repo, () => true)
  expect(held).toMatchObject({ authoritative: false, worktrees: [{ path: 'Q:/repo' }] })
  // A path check that misses the known roots lists every project not listed yet.
  await ensureAuthorizedRootsCache(desktopStore)
  expect(readTranslatedWorktreeGraph).not.toHaveBeenCalled()

  answer = () => void rememberWslMappedDriveRead('Q', 'Q:\\', 2)
  await listDetectedWorktreesForCapturedRepo(desktopStore, repo, () => true)
  expect(readTranslatedWorktreeGraph).toHaveBeenCalled()
})
