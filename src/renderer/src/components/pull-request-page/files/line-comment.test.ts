import { toast } from 'sonner'
import { expect, it, vi } from 'vitest'
import { addPRReviewCommentForRepo } from '@/components/github/github-work-item-comment-mutations'
import type { DiffSection } from '@/components/editor/diff/sections/diff-section-types'
import { addPullRequestLineComment } from './line-comment'

vi.mock('@/components/github/github-work-item-comment-mutations', () => ({
  addPRReviewCommentForRepo: vi.fn()
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

it('shows the review comment reason without Electron’s invoke wrapper', async () => {
  vi.mocked(addPRReviewCommentForRepo).mockRejectedValue(
    new Error("Error invoking remote method 'gh:addPRReviewComment': Error: Bad credentials")
  )
  const section: DiffSection = {
    key: 'src/a.ts',
    path: 'src/a.ts',
    status: 'modified',
    originalContent: '',
    modifiedContent: '',
    collapsed: false,
    loading: false,
    dirty: false,
    diffResult: null,
    largeDiffRenderLimit: null
  }

  const added = await addPullRequestLineComment({
    headSha: 'abc',
    section,
    lineNumber: 1,
    body: 'hi',
    repoPath: '/repo',
    repoId: 'repo',
    prNumber: 1,
    onCommentAdded: vi.fn()
  })

  expect(added).toBe(false)
  expect(toast.error).toHaveBeenCalledWith('Bad credentials')
})
