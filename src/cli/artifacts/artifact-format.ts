import type { ArtifactListItem, ArtifactListPage } from '../../shared/artifacts/artifacts'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'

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
  // Cursors belong to the cloud that issued them; keep a --api-url page 2 on that cloud.
  const cloud = apiUrl ? ` --api-url ${quoteCliCommandArgument(apiUrl)}` : ''
  return `${rows}\nMore artifacts: --cursor ${page.nextCursor}${cloud}`
}

export function formatArtifactShared(item: ArtifactListItem): string {
  return item.shareUrl
}
