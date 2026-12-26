import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitPush } from '../../remotes/remote'
import { commitChanges } from '../../source-control/mutations/commit-changes'
import { createConflictingRebaseRepo } from '../../source-control/mutations/rebase-real-git.test-fixture'
import { getStatus } from '../../source-control/status/status-read'
import { BranchSwitchRefusedError, switchBranchGuarded } from './branch-switch'

installRealWorkerThreadChildProcesses()

describe('a paused git am against real git', () => {
  const tempPaths: string[] = []

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  // Without -3, am stops on a patch that does not apply and leaves the checkout clean.
  function pauseCleanAm() {
    const { repoPath, git, write } = createConflictingRebaseRepo(tempPaths)
    const patchPath = join(repoPath, '.git', 'a.patch')
    writeFileSync(patchPath, git('format-patch', '-1', '--stdout', 'HEAD~1'))
    git('checkout', '--quiet', 'main')
    expect(() => git('am', patchPath)).toThrow()
    expect(git('status', '--porcelain')).toBe('')
    return { repoPath, git, write }
  }

  it('refuses a branch switch', async () => {
    const { repoPath, git } = pauseCleanAm()
    let checkedOut = false

    const switching = switchBranchGuarded(
      repoPath,
      'feature',
      {},
      {
        getStatus: () => getStatus(repoPath, { includeLineStats: false }),
        checkout: async () => {
          checkedOut = true
          return { skippedPaths: [] }
        },
        getAgentBlocker: async () => null
      }
    )

    await expect(switching).rejects.toThrow(BranchSwitchRefusedError)
    await expect(switching).rejects.toThrow(
      'Finish or abort the git am in progress before switching branches.'
    )
    expect(checkedOut).toBe(false)
    expect(git('branch', '--show-current').trim()).toBe('main')
  })

  it('refuses a push or force push', async () => {
    const { repoPath, git } = pauseCleanAm()
    const remotePath = mkdtempSync(join(tmpdir(), 'orca-paused-am-remote-'))
    tempPaths.push(remotePath)
    git('init', '--quiet', '--bare', remotePath)
    git('remote', 'add', 'origin', remotePath)

    for (const forceWithLease of [false, true]) {
      await expect(gitPush(repoPath, true, undefined, { forceWithLease })).rejects.toThrow(
        'Finish or abort the git am in progress before pushing.'
      )
    }
    expect(git('ls-remote', 'origin')).toBe('')
  })

  it('refuses a commit', async () => {
    const { repoPath, git, write } = pauseCleanAm()
    const head = git('rev-parse', 'HEAD').trim()
    write('d.txt', 'new\n')
    git('add', 'd.txt')

    await expect(commitChanges(repoPath, 'during am')).resolves.toEqual({
      success: false,
      error: 'Finish or abort the git am in progress before committing.',
      errorCode: 'gitAmInProgress'
    })
    expect(git('rev-parse', 'HEAD').trim()).toBe(head)
  })
})
