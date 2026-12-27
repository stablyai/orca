import type { RepoIcon } from '#shared/repository/appearance/repo-icon'

type ListingIcon = RepoIcon | Omit<Extract<RepoIcon, { type: 'image' }>, 'src'>

export function withoutUploadedIconData<T extends { repoIcon?: RepoIcon | null }>(
  row: T
): Omit<T, 'repoIcon'> & { repoIcon?: ListingIcon | null } {
  if (row.repoIcon?.type !== 'image' || row.repoIcon.source !== 'upload') {
    return row
  }
  const { src: _src, ...repoIcon } = row.repoIcon
  return { ...row, repoIcon }
}
