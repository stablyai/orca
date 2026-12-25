import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { WorktreeAtRiskLocalFiles } from '../../shared/worktree/removal/at-risk-local-files'
import { loadHooksAsync } from './archive-hook-config-lookup'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { readHooksFileAsync } from './hooks'

/** True when removal runs no Archive script because it reads the project root's orca.yaml, which is
 *  absent (a bare repository), while the checkout's own names one. */
export async function hasCheckoutOnlyArchiveHook(
  repo: WorkspaceHookOwner,
  worktreePath: string,
  root?: { exists: boolean }
): Promise<boolean> {
  if (getEffectiveHooksFromConfig(repo, null)?.scripts.archive) {
    return false
  }
  // An unreadable root file may name a script, so only a missing one counts.
  if ((root ?? (await readHooksFileAsync(repo.path))).exists) {
    return false
  }
  const checkoutHooks = await loadHooksAsync(worktreePath)
  return Boolean(getEffectiveHooksFromConfig(repo, checkoutHooks)?.scripts.archive)
}

/** The delete preview's ignored-file scan, with whether the checkout's Archive script won't run. */
export async function withCheckoutOnlyArchiveHook(
  scan: Promise<WorktreeAtRiskLocalFiles>,
  repo: WorkspaceHookOwner | null | undefined,
  worktreePath: string
): Promise<WorktreeAtRiskLocalFiles> {
  const [files, checkoutOnly] = await Promise.all([
    scan,
    repo ? hasCheckoutOnlyArchiveHook(repo, worktreePath) : false
  ])
  return checkoutOnly ? { ...files, archiveHookOnlyInCheckout: true } : files
}
