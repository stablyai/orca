import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocPreviewGrantRequest } from '../../../../../preload/api/document-preview/doc-preview-api'

const { gesture } = vi.hoisted(() => ({ gesture: { active: false } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-background-read', () => ({
  hasRecentUserGestureFor: (environmentId: string) =>
    gesture.active && environmentId === 'relayed-wsl:windows:wsl%3AUbuntu'
}))

const { ensureDocPreviewGrant, releaseDocPreviewGrant } = await import('./doc-preview-grants')

const location = {
  owner: {
    kind: 'runtime' as const,
    environmentId: 'relayed-wsl:windows:wsl%3AUbuntu',
    worktreeSelector: 'id:wt',
    worktreeRoot: '/home/me/repo'
  },
  requestBase: '/home/me/repo',
  root: '/home/me/repo/docs',
  entryRelativePath: 'docs/notes.md'
}
const mintGrant = vi.fn(async (request: DocPreviewGrantRequest) => ({
  grantId: `grant-${request.browserPageId}`,
  url: 'orca-doc://x'
}))

beforeEach(() => {
  mintGrant.mockClear()
  vi.stubGlobal('window', {
    api: { docPreview: { mintGrant, revokeGrant: vi.fn(async () => true) } }
  })
})
afterEach(() => {
  releaseDocPreviewGrant('restored')
  releaseDocPreviewGrant('clicked')
  vi.unstubAllGlobals()
  gesture.active = false
})

describe('ensureDocPreviewGrant', () => {
  it('mints a passive grant for a preview mounted without a gesture, as at launch restore', async () => {
    await ensureDocPreviewGrant('restored', location)
    expect(mintGrant).toHaveBeenCalledWith(expect.objectContaining({ wake: false }))
  })

  it('mints a waking grant for a preview a person just clicked open on that host', async () => {
    gesture.active = true
    await ensureDocPreviewGrant('clicked', location)
    expect(mintGrant).toHaveBeenCalledWith(expect.objectContaining({ wake: true }))
  })
})
