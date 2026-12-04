import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { inProcessWorker } from '../../../worker-threads/in-process-worker.test-fixture'
import type { WorktreeBasePollEvent } from '../creation/worktree-base-directory-poller'
import { startGitCommonPolling } from '../git/worktree-git-common-polling'
import { installWorktreeStatWorker } from './worktree-stat-client'
import type { WorktreeStatRequest, WorktreeStatResponse } from './worktree-stat-protocol'
import { runWorktreeStatQuery } from './worktree-stat-queries'

it.each(['exit', 'lost reply'])(
  'preserves the pre-failure Git baseline after worker %s',
  async (failure) => {
    const commonDirPath = await mkdtemp(join(tmpdir(), 'orca-worktree-stat-'))
    const head = join(commonDirPath, 'worktrees', 'linked', 'HEAD')
    await mkdir(join(commonDirPath, 'worktrees', 'linked'), { recursive: true })
    await writeFile(head, 'ref: refs/heads/before\n')
    const worker = inProcessWorker(
      async (request: WorktreeStatRequest): Promise<WorktreeStatResponse> => ({
        id: request.id,
        ok: true,
        result: await runWorktreeStatQuery(request)
      })
    )
    installWorktreeStatWorker(worker.factory)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const changes = Promise.withResolvers<WorktreeBasePollEvent[]>()
    const polling = await startGitCommonPolling(commonDirPath, changes.resolve, 2_000, {
      isWindowVisible: () => true,
      onWindowBecameVisible: () => () => {}
    })
    try {
      await writeFile(head, 'ref: refs/heads/after-worker-failure\n')
      await writeFile(join(commonDirPath, 'worktrees', 'linked', 'locked'), 'test\n')
      let failed = false
      const failOnce = () => {
        if (failed) {
          return false
        }
        failed = true
        return true
      }
      if (failure === 'exit') {
        worker.controls.crashesOn = failOnce
      } else {
        worker.controls.hangsOn = failOnce
      }
      await vi.advanceTimersByTimeAsync(2_000)
      if (failure === 'lost reply') {
        await vi.advanceTimersByTimeAsync(30_000)
      }
      await vi.advanceTimersByTimeAsync(2_000)
      expect(await changes.promise).toEqual([
        { type: 'update', path: head },
        { type: 'create', path: join(commonDirPath, 'worktrees', 'linked', 'locked') }
      ])
      expect(worker.controls.spawned).toBe(failure === 'exit' ? 2 : 1)
    } finally {
      await polling.unsubscribe()
      vi.useRealTimers()
      await rm(commonDirPath, { recursive: true, force: true })
    }
  }
)
