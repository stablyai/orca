import { describe, expect, it } from 'vitest'
import { assertArtifactPublicationExpected } from './artifact-publication-expectation'

const request = {
  sourceKey: 'file:report.md',
  content: '# Approved copy',
  contentType: 'text/markdown',
  fileName: 'report.md'
} as const
const first = 'https://share.example/a/first'
const second = 'https://share.example/a/second'

describe('publication identity approved by a document reader', () => {
  it('refuses a create that would overwrite a newly published copy', () => {
    expect(() =>
      assertArtifactPublicationExpected({ ...request, expectedShareUrl: null }, { shareUrl: first })
    ).toThrow('artifact_publication_changed')
  })
  it('refuses an update when its publication was removed or replaced', () => {
    expect(() =>
      assertArtifactPublicationExpected({ ...request, expectedShareUrl: first }, null)
    ).toThrow('artifact_publication_changed')
    expect(() =>
      assertArtifactPublicationExpected(
        { ...request, expectedShareUrl: first },
        { shareUrl: second }
      )
    ).toThrow('artifact_publication_changed')
  })
  it('admits the unchanged expectation and preserves existing callers without one', () => {
    expect(() =>
      assertArtifactPublicationExpected({ ...request, expectedShareUrl: null }, null)
    ).not.toThrow()
    expect(() =>
      assertArtifactPublicationExpected(
        { ...request, expectedShareUrl: first },
        { shareUrl: first }
      )
    ).not.toThrow()
    expect(() => assertArtifactPublicationExpected(request, { shareUrl: second })).not.toThrow()
  })
  it('recovers a completed create with its matching stored link', () => {
    expect(() =>
      assertArtifactPublicationExpected(
        { ...request, expectedShareUrl: first },
        { shareUrl: first },
        { ...request, content: '# Earlier create' }
      )
    ).not.toThrow()
  })
  it('refuses to replace the content of an uncertain earlier create', () => {
    expect(() =>
      assertArtifactPublicationExpected({ ...request, expectedShareUrl: null }, null, {
        ...request,
        content: '# Earlier create'
      })
    ).toThrow('artifact_publication_changed')
  })
})
