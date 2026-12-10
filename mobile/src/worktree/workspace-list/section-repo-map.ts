import type { Translate } from '../../i18n/mobile-i18n'
import type { SectionRepo, Worktree } from './workspace-list-types'

function pathBasename(path: string | undefined): string | undefined {
  const basename = path
    ?.trim()
    .replace(/[\\/]+$/g, '')
    .split(/[\\/]/)
    .findLast(Boolean)
    ?.trim()
  return basename || undefined
}

/** A catalog-missing row carries the repoId as its name; the checkout folder is the honest label. */
function displayNameForMissingRepo(worktree: Worktree, t: Translate): string {
  const hostName = worktree.repo?.trim()
  if (hostName && hostName !== worktree.repoId) {
    return hostName
  }
  return pathBasename(worktree.path) || hostName || t('common.unknown', 'Unknown')
}

export function buildSectionRepoMap(
  catalogRepos: readonly SectionRepo[],
  worktrees: readonly Worktree[],
  t: Translate
): Map<string, SectionRepo> {
  const repoMap = new Map(catalogRepos.map((repo) => [repo.id, repo]))
  for (const w of worktrees) {
    if (!repoMap.has(w.repoId)) {
      repoMap.set(w.repoId, {
        id: w.repoId,
        displayName: displayNameForMissingRepo(w, t),
        // Why: labels key on host + path, so a shared '' would let one stand-in rename another.
        path: typeof w.repoId === 'string' ? w.repoId : w.worktreeId,
        executionHostId: w.hostId
      })
    }
  }
  return repoMap
}
