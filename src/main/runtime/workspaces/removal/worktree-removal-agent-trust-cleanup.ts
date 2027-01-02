import { dirname } from 'node:path'
import { outsideWslUserAct } from '../../../wsl/discovery/wsl-user-act-scope'
import {
  blockedWslDistroForPath,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { readCheckoutRootState } from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR, splitWorktreeId } from '#shared/worktree/id'
import {
  type CheckoutRemovalGuard,
  removeOrcaCreatedAntigravityTrustOffMain,
  removeOrcaCreatedProjectTrustEntries
} from '../../../codex/trust/project-trust/codex-project-trust-worker-client'

/**
 * Drops the workspace trust entries Orca's preflight wrote for a removed
 * worktree's path (Codex `[projects."<path>"]`, Antigravity `trustedWorkspaces`).
 *
 * Why: worktree IDs are path-derived and can be recreated, so a stale entry would
 * pre-trust the next occupant of the path (#24697). Only call this once the
 * directory itself was deleted. A folder-workspace session id (::workspace:<uuid>)
 * names a folder that stays on disk for its siblings, so it never drops trust.
 *
 * Resolves once every recorded entry is written out so a removal can await it.
 * Errors degrade to a warning: an unwritable config must not fail an accepted
 * removal, and the ownership record stays for a later pass.
 */
export function dropOrcaCreatedAgentTrustForRemovedWorktree(
  worktreeId: string,
  guard?: CheckoutRemovalGuard
): Promise<void> {
  const worktreePath = splitWorktreeId(worktreeId)?.worktreePath
  if (!worktreePath || worktreePath.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)) {
    return Promise.resolve()
  }
  return Promise.all([
    removeOrcaCreatedAntigravityTrustOffMain(worktreePath, guard),
    removeOrcaCreatedProjectTrustEntries(worktreePath, guard).catch((error) => {
      console.warn('[codex-config] Failed to drop an Orca-created project trust entry:', error)
    })
  ]).then(() => undefined)
}

export function clearTrustIfPrimaryCheckoutGone(
  worktreeId: string,
  checkoutPath: string,
  sameOwner: () => boolean,
  options: { needsParent?: boolean } = {}
): Promise<void> {
  return outsideWslUserAct(async () => {
    const startedAt = performance.now()
    const check = wslStopTripwireForPath(checkoutPath)
    if (!sameOwner() || (await blockedWslDistroForPath(checkoutPath, null, { leaseMs: 0 }))) {
      return
    }
    check()
    if (!sameOwner() || (await readCheckoutRootState(checkoutPath)).kind !== 'absent') {
      return
    }
    if (options.needsParent) {
      check()
      // A missing workspace folder can be an unplugged drive, so its trust stays.
      if ((await readCheckoutRootState(dirname(checkoutPath))).kind !== 'directory') {
        return
      }
    }
    await dropOrcaCreatedAgentTrustForRemovedWorktree(worktreeId, {
      checkoutPath,
      startedAt,
      check,
      sameOwner
    })
  }).catch((cause) => console.warn('[worktree] Failed to clear removed checkout trust:', cause))
}
