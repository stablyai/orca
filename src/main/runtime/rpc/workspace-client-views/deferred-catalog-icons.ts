import type { RepoIcon } from '../../../../shared/repository/appearance/repo-icon'

/** Inline uploads travel with the full catalog after the interactive workspace reads. */
export function deferInlineCatalogIcons<T extends { repoIcon?: RepoIcon | null }>(
  rows: T[],
  defer?: boolean
): { rows: T[]; inlineIconsDeferred?: true } {
  if (!defer) {
    return { rows }
  }
  let deferred = false
  const projected = rows.map((row) => {
    if (row.repoIcon?.type !== 'image' || !row.repoIcon.src.startsWith('data:')) {
      return row
    }
    deferred = true
    return { ...row, repoIcon: undefined }
  })
  return deferred ? { rows: projected, inlineIconsDeferred: true } : { rows }
}
