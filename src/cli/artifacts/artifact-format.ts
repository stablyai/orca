import type { ArtifactListItem, ArtifactListPage } from '../../shared/artifacts/artifacts'

export function formatArtifactList(artifacts: readonly ArtifactListItem[]): string {
  if (artifacts.length === 0) {
    return 'No shared artifacts.'
  }
  return artifacts
    .map(({ artifact, shareUrl }) => {
      const name = artifact.title || artifact.originalFileName || artifact.slug
      return `${name}\n  id: ${artifact.slug}\n  updated: ${artifact.updatedAt}\n  url: ${shareUrl}`
    })
    .join('\n\n')
}

export function formatArtifactListPage(page: ArtifactListPage, apiUrl?: string): string {
  const rows = formatArtifactList(page.artifacts)
  if (!page.nextCursor) {
    return rows
  }
  return [
    rows,
    `More artifacts: --cursor ${page.nextCursor}${apiUrl ? ` --api-url ${apiUrl}` : ''}`
  ].join('\n')
}

export function formatArtifactShared(item: ArtifactListItem): string {
  return item.shareUrl
}
