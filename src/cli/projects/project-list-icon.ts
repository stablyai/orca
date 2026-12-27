import type { RepoIcon } from '#shared/repository/appearance/repo-icon'

type ListingIcon = RepoIcon | Omit<Extract<RepoIcon, { type: 'image' }>, 'src'>

export function withoutEmbeddedIconData<T extends { repoIcon?: RepoIcon | null }>(
  row: T
): Omit<T, 'repoIcon'> & { repoIcon?: ListingIcon | null } {
  if (row.repoIcon?.type !== 'image' || !/^data:/i.test(row.repoIcon.src)) {
    return row
  }
  const { src: _src, ...repoIcon } = row.repoIcon
  return { ...row, repoIcon }
}
