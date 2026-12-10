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
        displayName: w.repo || pathBasename(w.path) || t('common.unknown', 'Unknown'),
        // Why: labels key on host + path, so a shared '' would let one stand-in rename another.
        path: typeof w.repoId === 'string' ? w.repoId : w.worktreeId,
        executionHostId: w.hostId
      })
    }
  }
  return repoMap
}
