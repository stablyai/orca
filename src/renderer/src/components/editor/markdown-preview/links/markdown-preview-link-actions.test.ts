import { expect, it, vi } from 'vitest'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { handleMarkdownPreviewLinkClick } from './markdown-preview-link-actions'

vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: () => null
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  requireRuntimeTargetForFileOwner: vi.fn()
}))
vi.mock('@/runtime/files/metadata/runtime-file-metadata-client', () => ({
  statRuntimePath: vi.fn()
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))

it('supersedes an older link when a matched preview file is clicked', async () => {
  const worktree = makeWorktree({ id: 'repo::/docs', repoId: 'repo', path: '/docs' })
  const openMarkdownPreview = vi.fn()
  const isOlderRequestCurrent = beginLinkOpenRequest()
  const fileStat = Promise.withResolvers<Awaited<ReturnType<typeof statRuntimePath>>>()
  vi.mocked(statRuntimePath).mockReturnValueOnce(fileStat.promise)

  const opening = handleMarkdownPreviewLinkClick({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this click only needs preventDefault; absent modifier flags are false.
    event: { preventDefault() {} } as React.MouseEvent<HTMLAnchorElement>,
    href: './sibling.md',
    filePath: '/docs/source.md',
    context: {
      isMac: false,
      sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'paired' },
      sourceRoutingWorktreeId: worktree.id,
      resolvedSourceRuntimeEnvironmentId: 'paired',
      worktreeRoot: worktree.path,
      worktreesByRepo: { repo: [worktree] },
      sourceWorktree: worktree,
      activateMarkdownLink: vi.fn(),
      openFile: vi.fn(),
      openMarkdownPreview,
      setMarkdownViewMode: vi.fn(),
      scrollToAnchor: vi.fn()
    }
  })

  expect(isOlderRequestCurrent()).toBe(false)
  beginLinkOpenRequest()
  fileStat.resolve({ size: 10, isDirectory: false, mtime: 0 })
  await opening
  expect(openMarkdownPreview).not.toHaveBeenCalled()
})
