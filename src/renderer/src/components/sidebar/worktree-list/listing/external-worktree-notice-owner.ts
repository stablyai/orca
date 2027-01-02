import {
  getRepoExecutionHostId,
  getWorktreeExecutionHostId
} from '#shared/execution-host/execution-host'
import { resolveRuntimePath } from '#shared/file-access/cross-platform-path'
import type { Repo } from '#shared/repository/repo-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { DetectedWorktreeListResult } from '#shared/worktree/types'
import { normalizeExternalWorktreeInboxPath } from '#shared/worktree/visibility/external-worktree-inbox'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'
import type { AppState } from '@/store/types'

type DetectedByRepo = Readonly<Record<string, DetectedWorktreeListResult | undefined>>

/** What both notices about worktrees made outside Orca are worked out from. */
export type ExternalWorktreeNoticeInputs = {
  repos: readonly Repo[]
  visibleReposForRows: readonly Repo[]
  detectedWorktreesByRepo: AppState['detectedWorktreesByRepo']
  filterRepoIds: readonly string[]
  visibilitySettings: Pick<GlobalSettings, 'worktreeVisibilityDefaults'> | null
  visibilityDefaultsByHost: AppState['worktreeVisibilityDefaultsByHost']
}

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
      const members = worktree.taskFolderMembers
      if (!members) {
        continue
      }
      const hostId = getWorktreeExecutionHostId(worktree, undefined)
      const ownKey = checkoutKey(hostId, worktree.path)
      const anchor = members.find((member) => checkoutKey(hostId, member.checkoutPath) === ownKey)
      const toTaskRoot = anchor?.relativePath.replace(/[^/]+/g, '..')
      for (const { checkoutPath, sourcePath, relativePath } of members) {
        if (!checkoutPath || checkoutPath === sourcePath) {
          continue
        }
        keys.add(checkoutKey(hostId, checkoutPath))
        if (toTaskRoot) {
          // Git lists real paths, so under a linked workspace root only the anchor locates its siblings.
          keys.add(
            checkoutKey(hostId, resolveRuntimePath(worktree.path, `${toTaskRoot}/${relativePath}`))
          )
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
