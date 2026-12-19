import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runWithGitFetchHeadLock } from '../../../shared/git/fetch/git-fetch-head-lock'
import { REF_MAINTENANCE_QUIET_PERIOD_MS } from '../../../shared/git/maintenance/repo-ref-maintenance-policy'
import { runWithGitWorktreeOperationLock } from '../../../shared/git/worktrees/git-worktree-operation-lock'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import type { WorkerThreadChildRequest } from '../../worker-thread-child-process/worker-thread-child-process-protocol'
import {
  disposeLocalRepoRefMaintenance,
  getLocalRepoRefMaintenance,
  setRepoMaintenanceActivityProbe,
  withRepoRefMaintenancePaused
} from '../refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from './git-exec-file'
import { isGitWorktreeMutationInFlight } from './git-worktree-mutation-state'
import { trackGitOperationWriters } from './git-writer-lifetime'

it.skipIf(process.platform !== 'win32')(
  'releases Git write, fetch, maintenance, and removal fences after the worker exits before its PID reply',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-git-lost-launch-'))
    try {
      await mkdir(join(cwd, '.git'))
      vi.spyOn(workerProcesses, 'whenSpawnWorkerReady').mockResolvedValue(true)
      const spawn = vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread')
      for (const args of [['fetch'], ['worktree', 'remove', 'checkout']]) {
        const transport = Object.assign(new EventEmitter(), {
          postMessage: (request: WorkerThreadChildRequest) => {
            if (request.type === 'spawn') {
              queueMicrotask(() => transport.emit('exit', 1))
            }
          },
          unref: () => {},
          terminate: async () => 0
        })
        const host = new workerProcesses.WorkerThreadChildProcessHost(() => transport)
        const ready = host.whenReady()
        transport.emit('message', { type: 'ready' })
        await ready
        spawn.mockImplementation((spec) => host.spawn(spec))

        const lifetime = trackGitOperationWriters({})
        const run = withRepoRefMaintenancePaused(
          'test Git mutation',
          () =>
            runWithGitWorktreeOperationLock(
              cwd,
              undefined,
              () =>
                gitExecFileAsync(args, {
                  ...lifetime.options,
                  cwd,
                  env: { ...process.env, GIT_SSH_COMMAND: 'ssh' }
                }),
              lifetime.waitForWriters
            ),
          lifetime.waitForWriters
        )
        await expect(run).rejects.toMatchObject({ code: 'ERR_ORCA_WORKER_CHILD_ABANDONED' })
        expect(lifetime.waitForWriters?.()).toBeNull()

        const signal = AbortSignal.timeout(2_000)
        await expect(runWithGitFetchHeadLock(cwd, signal, async () => 'acquired')).resolves.toBe(
          'acquired'
        )
        await expect(
          runWithGitWorktreeOperationLock(cwd, signal, async () => 'acquired')
        ).resolves.toBe('acquired')
        await expect(isGitWorktreeMutationInFlight(cwd, {})).resolves.toBe(false)
      }

      vi.useFakeTimers()
      setRepoMaintenanceActivityProbe(() => false)
      let probed = false
      getLocalRepoRefMaintenance().arm({
        key: cwd,
        resolveRefsDirectory: async () => undefined,
        isOptedOut: async () => {
          probed = true
          return true
        },
        packRefs: async () => {}
      })
      await vi.advanceTimersByTimeAsync(REF_MAINTENANCE_QUIET_PERIOD_MS)
      expect(probed).toBe(true)
    } finally {
      await disposeLocalRepoRefMaintenance()
      setRepoMaintenanceActivityProbe(null)
      vi.useRealTimers()
      vi.restoreAllMocks()
      await rm(cwd, { recursive: true, force: true })
    }
  }
)
