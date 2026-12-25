import { describe, expect, it } from 'vitest'
import { resolveCommittedDocPreviewDocument } from './doc-preview-committed-document'

const grantId = 'a'.repeat(32)
const tabDocument = {
  filePath: 'C:\\repo\\docs\\index.html',
  relativePath: 'docs/index.html',
  worktreeId: 'worktree',
  runtimeEnvironmentId: 'env',
  externalSshTargetId: null
}
const grant = {
  grantId,
  url: `orca-preview://${grantId}/docs/index.html`,
  location: {
    owner: {
      kind: 'runtime' as const,
      environmentId: 'env',
      worktreeSelector: 'id:worktree',
      worktreeRoot: 'C:\\repo'
    },
    requestBase: 'C:\\repo',
    root: 'C:\\repo\\docs',
    entryRelativePath: 'docs/index.html'
  }
}

describe('resolveCommittedDocPreviewDocument', () => {
  it('names the page a preview link navigated to, on its host', () => {
    expect(
      resolveCommittedDocPreviewDocument(
        tabDocument,
        grant,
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
        grant,
        `orca-preview://${grantId}/..%2f..%5csecrets.html`
      )
    ).toEqual(tabDocument)
  })
})
