import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../../persistence/persistence-test-harness'
import { resolveRegisteredWorktreePath } from '../removal/registered-worktree-roots-cache'
import {
  invalidateDetectedWorktreeScanCache,
  listDetectedGitWorktrees
} from './detected-worktree-scan-cache'

it.runIf(process.platform === 'darwin')(
  'retains the existing main checkout identity across a case-only rename unless both spellings have metadata',
  async ({ skip }) => {
    testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-main-case-')))
    const original = join(testState.dir, 'Project')
    const renamed = join(testState.dir, 'project')
    const repo = makeRepo({ id: 'case-rename', path: original })
    try {
      await promisify(execFile)('git', ['init', '-q', original])
      const store = createStore()
      store.addRepo(repo)
      const register = (path: string) =>
        store.setWorktreeMeta(hostWorktreeTarget({ id: `${repo.id}::${path}`, hostId: 'local' }), {
          displayName: 'Main'
        })
      register(original)
      await rename(original, renamed)
      if (!existsSync(original)) {
        skip('Volume is case sensitive')
      }
      const first = await listDetectedGitWorktrees(store, repo)
      expect(first.gitWorktrees[0]?.path).toBe(original)
      expect(await resolveRegisteredWorktreePath(renamed, store)).toBe(renamed)

      register(renamed)
      invalidateDetectedWorktreeScanCache(repo.id)
      const conflicting = await listDetectedGitWorktrees(store, repo)
      expect(conflicting.gitWorktrees[0]?.path).toBe(renamed)
    } finally {
      await closeTestStores()
      await rm(testState.dir, { recursive: true, force: true })
    }
  }
)
