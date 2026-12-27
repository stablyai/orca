import { statfs } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { hasErrorCode } from '#shared/errors/errno-code'
import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../orchestration-error'
import { getWorktreeCreationMirrorDistro } from '../../../../workspaces/execution-host/project-runtime-git-options'
import {
  computeWorktreePathAsync,
  getWorktreePathSettings
} from '../../../../workspaces/paths/worktree-logic'
import { assertWslUncPathRunning } from '../../../../wsl/filesystem/wsl-unc-access-gate'

const GIB = 1024 ** 3

async function freeBytes(path: string, creating: boolean): Promise<number> {
  try {
    const { bavail, bsize } = await statfs(path)
    return bavail * bsize
  } catch (error) {
    // A new worktree's parent may not exist yet. Never create it just to measure its volume.
    const parent = dirname(path)
    if (creating && hasErrorCode(error, 'ENOENT') && parent !== path) {
      return freeBytes(parent, true)
    }
    throw error
  }
}

async function checkVolume(
  path: string,
  label: string,
  minimum: number,
  creating = false
): Promise<void> {
  await assertWslUncPathRunning(path)
  const free = await freeBytes(path, creating)
  if (free < minimum * GIB) {
    throw new OrchestrationError(
      'worker_disk_space_low',
      `Worker not started. The ${label} drive has ${Math.floor((free / GIB) * 100) / 100} GiB free. This host requires at least ${minimum} GiB.`,
      { effectsApplied: false, freeBytes: free, minimumBytes: minimum * GIB }
    )
  }
}

export async function checkWorkerDiskSpace(
  runtime: OrcaRuntimeService,
  workspace: Awaited<ReturnType<OrcaRuntimeService['showManagedTerminalWorkspace']>> | undefined,
  newRepoSelector: string | undefined
): Promise<void> {
  const minimum = Number(process.env.ORCA_WORKER_MIN_FREE_GIB)
  if (!Number.isFinite(minimum) || minimum <= 0) {
    return
  }
  if (!workspace && !newRepoSelector) {
    throw new OrchestrationError(
      'worktree_not_found_on_server',
      'No workspace was found on the worker server.',
      { effectsApplied: false }
    )
  }
  let drive = 'Orca data'
  try {
    await checkVolume(getAppEnvironment().getPath('userData'), drive, minimum)
    drive = 'workspace'
    const store = runtime.requireStore()
    if (workspace) {
      const host = getWorktreeExecutionHostId(workspace, store.getRepo(workspace.repoId))
      if (host === LOCAL_EXECUTION_HOST_ID) {
        await checkVolume(workspace.path, drive, minimum)
      }
    } else if (newRepoSelector) {
      const repo = await runtime.showRepo(newRepoSelector)
      if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
        return
      }
      const mirror = getWorktreeCreationMirrorDistro(store, repo)
      await assertWslUncPathRunning(repo.path, mirror)
      const settings = getWorktreePathSettings(repo, store.getSettings(), mirror)
      const parent = await computeWorktreePathAsync('', repo.path, settings)
      await checkVolume(parent, drive, minimum, true)
    }
  } catch (error) {
    if (error instanceof OrchestrationError) {
      throw error
    }
    throw new OrchestrationError(
      'worker_disk_space_unavailable',
      `Worker not started. Orca could not check free space on the ${drive} drive. Check that the drive is accessible on the worker host.`,
      { effectsApplied: false }
    )
  }
}
