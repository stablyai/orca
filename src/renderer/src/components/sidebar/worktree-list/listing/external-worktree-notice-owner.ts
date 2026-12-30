import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { normalizeExternalWorktreeInboxPath } from '#shared/worktree/visibility/external-worktree-inbox'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'

type DetectedByRepo = Readonly<Record<string, DetectedWorktreeListResult | undefined>>

const memberCheckoutsByScan = new WeakMap<DetectedByRepo, ReadonlySet<string>>()

const checkoutKey = (hostId: string, path: string): string =>
  `${hostId}::${normalizeExternalWorktreeInboxPath(path)}`

/** Checkouts Orca made for multi-repo workspaces; each repo's own scan calls them external. */
function memberCheckoutsOf(detectedByRepo: DetectedByRepo): ReadonlySet<string> {
  const known = memberCheckoutsByScan.get(detectedByRepo)
  if (known) {
    return known
  }
  const keys = new Set<string>()
  for (const detected of Object.values(detectedByRepo)) {
    for (const worktree of detected?.worktrees ?? []) {
      for (const { checkoutPath, sourcePath } of worktree.taskFolderMembers ?? []) {
        if (checkoutPath && checkoutPath !== sourcePath) {
          keys.add(checkoutKey(getWorktreeExecutionHostId(worktree, undefined), checkoutPath))
        }
      }
    }
  }
  memberCheckoutsByScan.set(detectedByRepo, keys)
  return keys
}

/** `allRepos` is the unfiltered catalog: a twin hidden from the sidebar still owns its rows. */
export function detectedWorktreesForNotice(
  detectedByRepo: DetectedByRepo,
  repo: Repo,
  allRepos: readonly Repo[]
): DetectedWorktreeListResult | undefined {
  const detected = detectedByRepo[repo.id]
  if (!detected) {
    return undefined
  }
  const hostId = getRepoExecutionHostId(repo)
  const options = worktreeHostMatchOptions({ repos: allRepos }, repo.id, hostId)
  const memberCheckouts = memberCheckoutsOf(detectedByRepo)
  return {
    ...detected,
    worktrees: detected.worktrees.filter(
      (worktree) =>
        worktreeMatchesHost(worktree, hostId, options) &&
        !memberCheckouts.has(
          checkoutKey(getWorktreeExecutionHostId(worktree, undefined, hostId), worktree.path)
        )
    )
  }
}
