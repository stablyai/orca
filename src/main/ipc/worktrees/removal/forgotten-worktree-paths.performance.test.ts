import * as compatibility from '../../../persistence/tracking-repos/project-host-compatibility'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import {
  releaseForgottenWorktreePaths,
  rememberForgottenWorktreePaths
} from './forgotten-worktree-paths'

vi.mock('electron', () => ({ app: { getPath: () => testState.dir } }))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-forgotten-worktree-paths-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

const member: TaskFolderMemberCheckout = {
  memberId: 'm1',
  displayName: 'api',
  kind: 'git',
  sourcePath: '/api',
  checkoutPath: '/tasks/t1/api',
  relativePath: 'api',
  repoId: 'r2'
}

// #75870 scanned all repos per Task Folder member and projected all setups per write.
it('avoids full catalog reads and setup projections through forget and recreation', () => {
  vi.useFakeTimers()
  try {
    const store = createStore()
    const repo = makeRepo()
    store.addRepo(repo)
    const members = Array.from({ length: 20 }, (_, i) => {
      const repoId = `api-${i}`
      store.addRepo(makeRepo({ id: repoId, path: `/${repoId}` }))
      return { ...member, repoId, checkoutPath: `/tasks/${repoId}` }
    })
    const reads = vi.spyOn(store, 'getRepos')
    const projections = vi.spyOn(compatibility, 'applyProjectHostSetupCompatibilityState')
    releaseForgottenWorktreePaths(store, repo, '/web', members)
    rememberForgottenWorktreePaths(store, repo, '/web', members)
    expect(store.getRepo('api-19')?.forgottenWorktreePaths).toEqual(['/tasks/api-19'])
    releaseForgottenWorktreePaths(store, repo, '/web', members)
    expect(store.getRepo('api-19')?.forgottenWorktreePaths).toEqual([])
    expect(reads).toHaveBeenCalledTimes(0)
    expect(projections).toHaveBeenCalledTimes(0)
  } finally {
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})
