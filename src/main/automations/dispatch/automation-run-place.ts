import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

/** The folder a run starts in, with the distro its project's Git runs in. */
export type AutomationRunPlace = { path: string; wslDistro: string | undefined }

/** Runs before a manual run is saved; a throw refuses it. Null: nothing starts on this computer. */
export type BeforeManualRun = (place: AutomationRunPlace | null) => Promise<void>

export function automationRunPlace(store: Store, target: RunTarget): AutomationRunPlace | null {
  if (!runsOnThisComputer(target)) {
    return null
  }
  let wslDistro: string | undefined
  try {
    // A bot target has no project runtime; its folder path alone names a UNC distro.
    wslDistro =
      'repo' in target ? getLocalProjectWorktreeGitOptions(store, target.repo).wslDistro : undefined
  } catch {
    // A runtime needing repair fails its own dispatch; the path alone still names a UNC distro.
  }
  return { path: target.cwd, wslDistro }
}

/** A Windows SSH host can have the same share path as a project of this computer. */
export function runsOnThisComputer(target: RunTarget): boolean {
  return !('repo' in target) || getRepoExecutionHostId(target.repo) === LOCAL_EXECUTION_HOST_ID
}
