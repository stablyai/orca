import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Automation } from '#shared/automations/automation-definition'
import { isFolderRepo } from '#shared/repository/repo-kind'
import { getWorktreeCreationLayout } from '../../workspaces/paths/worktree-logic'
import type { Store } from '../../persistence/loading-store/store'
import { getLocalProjectWorktreeGitOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

/** The folder a run starts in, with the distro its project's Git runs in. */
export type AutomationRunPlace = { path: string; wslDistro: string | undefined }

/** Runs before a manual run is saved; a throw refuses it. No places: nothing starts on this computer. */
export type BeforeManualRun = (places: AutomationRunPlace[]) => Promise<void>

/** Where a manual run starts, and where it creates its workspace when each run gets a new one. */
export function manualRunPlaces(
  store: Store,
  automation: Automation,
  target: RunTarget
): AutomationRunPlace[] {
  const place = automationRunPlace(store, target)
  if (!place) {
    return []
  }
  return 'repo' in target &&
    automation.workspaceMode === 'new_per_run' &&
    !isFolderRepo(target.repo)
    ? [place, { ...place, path: getWorktreeCreationLayout(target.repo, store.getSettings()).path }]
    : [place]
}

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
