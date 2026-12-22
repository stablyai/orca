import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { hostWorktreeTarget } from '../../../shared/worktree/host-qualified-identity'
import { listDetectedGitWorktrees } from '../../ipc/worktrees/listing/detected-worktree-scan-cache'
import { mergeWorktree } from '../../ipc/worktrees/metadata/worktree-metadata-merge'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../../persistence/persistence-test-harness'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'

installRealWorkerThreadChildProcesses()

it.runIf(process.platform === 'darwin')(
  'keeps the saved main worktree ID when Git reports a case-only rename',
  async ({ onTestFinished, skip }) => {
    testState.dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-registered-main-')))
    onTestFinished(async () => {
      await closeTestStores()
      await rm(testState.dir, { recursive: true, force: true })
    })

    const path = join(testState.dir, 'Projects')
    await mkdir(path)
    await promisify(execFile)('git', ['init', '-q', '-b', 'main'], { cwd: path })
    const store = createStore()
    const repo = makeRepo({ id: 'repo', path })
    store.addRepo(repo)
    const id = `repo::${path}`
    store.setWorktreeMeta(hostWorktreeTarget({ id, hostId: 'local' }), { displayName: 'Pinned' })

    await rename(path, join(testState.dir, 'projects'))
    if (!existsSync(path)) {
      skip('Requires a case-insensitive volume')
    }
    const { gitWorktrees } = await listDetectedGitWorktrees(store, repo)
    expect(mergeWorktree(repo.id, gitWorktrees[0], undefined).id).toBe(id)
  }
)
