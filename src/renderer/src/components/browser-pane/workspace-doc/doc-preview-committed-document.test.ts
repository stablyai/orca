import { describe, expect, it, vi } from 'vitest'
import type { DocPreviewGrantHandle } from '@/lib/browser/documents/doc-preview-grants'
import {
  createDocPreviewLocationRestore,
  recordDocPreviewInPageHash,
  recordDocPreviewLocation,
  resolveCommittedDocPreviewDocument,
  resolveRestoredDocPreviewUrl
} from './doc-preview-committed-document'

const grantId = 'a'.repeat(32)
const otherGrantId = 'b'.repeat(32)
const tabDocument = {
  filePath: 'C:\\repo\\docs\\index.html',
  relativePath: 'docs/index.html',
  worktreeId: 'worktree',
  runtimeEnvironmentId: 'env',
  externalSshTargetId: null
}
const makeGrant = (): DocPreviewGrantHandle => ({
  grantId,
  url: `orca-preview://${grantId}/docs/index.html`,
  location: {
    owner: {
      kind: 'runtime',
      environmentId: 'env',
      worktreeSelector: 'id:worktree',
      worktreeRoot: 'C:\\repo'
    },
    requestBase: 'C:\\repo',
    root: 'C:\\repo\\docs',
    entryRelativePath: 'docs/index.html'
  }
})

describe('resolveCommittedDocPreviewDocument', () => {
  it('names the page a preview link navigated to, on its host', () => {
    expect(
      resolveCommittedDocPreviewDocument(
        tabDocument,
        makeGrant(),
        `orca-preview://${grantId}/docs/q3%20report.html?tab=1#chart`
      )
    ).toEqual({
      ...tabDocument,
      filePath: 'C:\\repo\\docs\\q3 report.html',
      relativePath: 'docs/q3 report.html'
    })
  })

  it('keeps the tab document when an encoded path would leave the workspace', () => {
    expect(
      resolveCommittedDocPreviewDocument(
        tabDocument,
        makeGrant(),
        `orca-preview://${grantId}/..%2f..%5csecrets.html`
      )
    ).toEqual(tabDocument)
  })
})

describe('remembered doc-preview location restoration', () => {
  it('restores a same-grant location and hash updates while rejecting cross-grant, traversal, and pushState path rewrites', () => {
    const grant = makeGrant()
    expect(
      recordDocPreviewLocation(grant, `orca-preview://${grantId}/docs/q3%20report.html?tab=1#chart`)
    ).toBe(true)
    expect(resolveRestoredDocPreviewUrl(grant)).toBe(
      `orca-preview://${grantId}/docs/q3%20report.html?tab=1#chart`
    )

    // Legitimate in-page fragment navigation updates only the hash.
    expect(
      recordDocPreviewInPageHash(
        grant,
        `orca-preview://${grantId}/docs/q3%20report.html?tab=1#slide/3`
      )
    ).toBe(true)
    expect(resolveRestoredDocPreviewUrl(grant)).toBe(
      `orca-preview://${grantId}/docs/q3%20report.html?tab=1#slide/3`
    )

    // pushState changing path or query, cross-grant URLs, and encoded traversals are rejected.
    expect(
      recordDocPreviewInPageHash(grant, `orca-preview://${grantId}/docs/private.html?tab=1#slide/3`)
    ).toBe(false)
    expect(recordDocPreviewLocation(grant, `orca-preview://${otherGrantId}/docs/other.html`)).toBe(
      false
    )
    expect(
      recordDocPreviewLocation(grant, `orca-preview://${grantId}/..%2f..%5csecrets.html`)
    ).toBe(false)
    expect(resolveRestoredDocPreviewUrl(grant)).toBe(
      `orca-preview://${grantId}/docs/q3%20report.html?tab=1#slide/3`
    )
  })

  it('ignores 403 navigations and falls back to entry on 404 restore without wiping lastUrl until entry commits', () => {
    const grant = makeGrant()
    const onFallbackToEntry = vi.fn()
    const first = createDocPreviewLocationRestore(onFallbackToEntry)
    expect(first.beginAttach(grant)).toBe(grant.url)

    const linkedUrl = `orca-preview://${grantId}/docs/lesson.html?step=2#top`
    first.onLoadStarted(linkedUrl, grant.url)
    first.onMainFrameHttpStatus(200, linkedUrl)
    expect(first.onDocumentCommitted(linkedUrl)).toBe(true)

    // Electron fires did-frame-navigate (status) before did-navigate (commit).
    const deniedUrl = `orca-preview://${grantId}/secret/private.html`
    first.onLoadStarted(deniedUrl, grant.url)
    first.onMainFrameHttpStatus(403, deniedUrl)
    expect(first.onDocumentCommitted(deniedUrl)).toBe(false)

    const second = createDocPreviewLocationRestore(onFallbackToEntry)
    expect(second.beginAttach(grant)).toBe(linkedUrl)
    second.onLoadStarted(linkedUrl, grant.url)
    second.onMainFrameHttpStatus(404, linkedUrl)
    expect(onFallbackToEntry).toHaveBeenCalledWith(grant.url)
    expect(second.shouldIgnoreLoadStop()).toBe(true)
    expect(second.onLoadFailed()).toBe(true)
    // Failing restore's did-navigate commit (even without #hash) must not overwrite lastUrl during fallback.
    second.onDocumentCommitted(`orca-preview://${grantId}/docs/lesson.html?step=2`)
    expect(resolveRestoredDocPreviewUrl(grant)).toBe(linkedUrl)

    second.onLoadStarted(grant.url, grant.url)
    expect(second.shouldIgnoreLoadStop()).toBe(false)
    second.onMainFrameHttpStatus(200, grant.url)
    second.onDocumentCommitted(grant.url)
    expect(resolveRestoredDocPreviewUrl(grant)).toBe(grant.url)
  })
})
