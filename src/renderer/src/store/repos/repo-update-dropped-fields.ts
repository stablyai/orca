import type { Repo } from '../../../../shared/repository/repo-types'
import type { RepoUpdate } from './repo-state'

/** An older host drops fields it doesn't know and still answers with its row, which would read as saved. */
export function hostDroppedRepoUpdate(
  updates: RepoUpdate,
  saved: Repo | null | undefined
): boolean {
  return (
    (updates.projectGroupOrder !== undefined &&
      (!saved || (saved.projectGroupOrder ?? null) !== updates.projectGroupOrder)) ||
    (updates.dictationTerms !== undefined &&
      JSON.stringify(saved?.dictationTerms ?? []) !== JSON.stringify(updates.dictationTerms)) ||
    (updates.hiddenAt !== undefined && (saved?.hiddenAt ?? null) !== updates.hiddenAt) ||
    (updates.browserProfileId !== undefined &&
      (saved?.browserProfileId ?? null) !== updates.browserProfileId) ||
    (updates.nestWorkspaces !== undefined &&
      (saved?.nestWorkspaces ?? null) !== updates.nestWorkspaces)
  )
}
