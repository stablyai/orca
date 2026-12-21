import { getHostSectionCollapseKey } from '../../../../shared/sidebar-list/hosts/host-section-collapse'
import type { WslMoveRewriteScope } from './wsl-move-rewrite-scope'

/** A moved repo's folded project header gains its host copy's key, since each host's copy folds on its own. */
export function addHostProjectGroups(
  groups: string[] | undefined,
  scope: WslMoveRewriteScope
): string[] | null {
  if (!groups) {
    return null
  }
  const added: string[] = []
  for (const key of groups) {
    const repoId = getProjectHeaderRepoId(key)
    if (!repoId || !scope.repoInScope(repoId)) {
      continue
    }
    const hostKey = getHostSectionCollapseKey(key, scope.destinationHostId)
    if (!groups.includes(hostKey) && !added.includes(hostKey)) {
      added.push(hostKey)
    }
  }
  return added.length > 0 ? [...groups, ...added] : null
}

/** The repo a header key folds on its own: `repo:<id>`, or one host setup's `project:…::setup:<id>`. */
function getProjectHeaderRepoId(key: string): string | null {
  if (key.includes(':host:')) {
    return null
  }
  if (key.startsWith('repo:')) {
    return key.slice('repo:'.length)
  }
  const setupIndex = key.indexOf('::setup:')
  return key.startsWith('project:') && setupIndex !== -1
    ? key.slice(setupIndex + '::setup:'.length)
    : null
}
