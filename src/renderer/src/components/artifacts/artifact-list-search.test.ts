import { describe, expect, it } from 'vitest'
import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import { filterArtifactsBySearchQuery } from './artifact-list-search'

function artifactWithFileName(originalFileName: string): ArtifactListItem {
  return {
    shareUrl: 'https://example.com/a/cafe',
    artifact: {
      version: 1,
      slug: 'cafe',
      title: null,
      originalFileName,
      sourceContentType: 'text/markdown',
      renderedContentType: 'text/html',
      createdAt: '2026-06-15T12:00:00.000Z',
      updatedAt: '2026-06-15T12:00:00.000Z',
      expiresAt: '2026-06-16T12:00:00.000Z',
      byteSize: 1,
      deletedAt: null
    }
  }
}

describe('filterArtifactsBySearchQuery', () => {
  it('matches macOS NFD filenames and NFC queries in both directions', () => {
    const nfdItem = artifactWithFileName('Café.md'.normalize('NFD'))
    const nfcItem = artifactWithFileName('Café.md')
    expect(filterArtifactsBySearchQuery([nfdItem], 'café')).toEqual([nfdItem])
    expect(filterArtifactsBySearchQuery([nfcItem], 'café'.normalize('NFD'))).toEqual([nfcItem])
    expect(filterArtifactsBySearchQuery([nfdItem, nfcItem], 'cafe')).toEqual([nfdItem, nfcItem])
  })
})
