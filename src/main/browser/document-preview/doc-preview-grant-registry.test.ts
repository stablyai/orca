import { afterEach, describe, expect, it } from 'vitest'
import {
  authorizeDocPreviewDirectory,
  mintDocPreviewGrant,
  resolveDocPreviewTargetPath,
  revokeAllDocPreviewGrants,
  withdrawDocPreviewDirectory
} from './doc-preview-grant-registry'

const owner = {
  kind: 'runtime' as const,
  environmentId: 'env-a',
  worktreeSelector: 'workspace',
  worktreeRoot: '/work/repo'
}

function mintReviewPage(trustedDirectories: { requestBase: string; directory: string }[]) {
  return mintDocPreviewGrant({
    owner,
    requestBase: '/work/repo',
    root: '/work/repo/docs/review',
    entryRelativePath: 'docs/review/index.html',
    browserPageId: 'page-1',
    trustedDirectories
  })
}

describe('remembered document preview folders', () => {
  afterEach(() => revokeAllDocPreviewGrants())

  it('apply only inside the same request base and never widen it', () => {
    const grant = mintReviewPage([
      { requestBase: '/work/repo', directory: '/work/repo/docs/assets/fonts' },
      { requestBase: '/work/repo/', directory: '/work/repo/docs/assets/fonts/' },
      // Outside the workspace boundary, or remembered for another workspace: ignored.
      { requestBase: '/work/repo', directory: '/work/other' },
      { requestBase: '/work/repo', directory: '/work' },
      { requestBase: '/work/other', directory: '/work/repo/secrets' }
    ])

    expect(grant.authorizedRoots).toEqual(['/work/repo/docs/assets/fonts'])
    expect(resolveDocPreviewTargetPath(grant, 'docs/assets/fonts/a.woff2')).toBe(
      '/work/repo/docs/assets/fonts/a.woff2'
    )
    expect(resolveDocPreviewTargetPath(grant, 'secrets/key.txt')).toBeNull()
    expect(resolveDocPreviewTargetPath(grant, '../other/x.txt')).toBeNull()
  })

  it('authorize names the bounded host folder, and withdraw removes it from live grants', () => {
    const grant = mintReviewPage([])

    expect(authorizeDocPreviewDirectory(grant.id, 'docs/assets/fonts/a.woff2')).toBe(
      '/work/repo/docs/assets/fonts'
    )
    expect(authorizeDocPreviewDirectory(grant.id, '../outside/a.woff2')).toBeNull()

    withdrawDocPreviewDirectory({
      environmentId: 'env-b',
      requestBase: '/work/repo',
      directory: '/work/repo/docs/assets/fonts'
    })
    expect(grant.authorizedRoots).toEqual(['/work/repo/docs/assets/fonts'])

    withdrawDocPreviewDirectory({
      environmentId: 'env-a',
      requestBase: '/work/repo',
      directory: '/work/repo/docs/assets/fonts'
    })
    expect(resolveDocPreviewTargetPath(grant, 'docs/assets/fonts/a.woff2')).toBeNull()
  })
})
