// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import GitLabItemDialog from './GitLabItemDialog'

const api = vi.hoisted(() => ({ workItemDetails: vi.fn(), addMRInlineComment: vi.fn() }))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({ gitLabApiFor: () => api }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const mergeRequest = (number: number): GitLabWorkItem => ({
  id: `gitlab-mr-${number}`,
  type: 'mr',
  number,
  title: `MR ${number}`,
  state: 'opened',
  url: '',
  labels: [],
  updatedAt: '',
  author: null,
  repoId: 'repo'
})

const dialog = (item: GitLabWorkItem | null) => (
  <GitLabItemDialog item={item} repoPath="/repo" repoId="repo" onClose={() => {}} />
)

const openTab = (name: RegExp) =>
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })

const draftBox = () => screen.findByPlaceholderText<HTMLTextAreaElement>('Inline comment')

async function writeInlineComment(body: string): Promise<void> {
  openTab(/Files/)
  fireEvent.change(await draftBox(), { target: { value: body } })
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'a.ts' } })
  fireEvent.change(screen.getByPlaceholderText('Line'), { target: { value: '1' } })
}

const submitButton = () => screen.getAllByRole<HTMLButtonElement>('button', { name: 'Comment' })[0]

async function sendOnFirstMergeRequest() {
  const { promise, resolve } = Promise.withResolvers<unknown>()
  api.workItemDetails.mockImplementation(async ({ iid }: { iid: number }) => ({
    item: mergeRequest(iid),
    body: '',
    comments: [],
    baseSha: 'b',
    startSha: 's',
    headSha: 'h',
    files: [{ path: 'a.ts', status: 'modified', additions: 1, deletions: 0, isBinary: false }]
  }))
  api.addMRInlineComment.mockReturnValue(promise)
  const view = render(dialog(mergeRequest(1)))
  await writeInlineComment('same text')
  fireEvent.click(submitButton())
  const finish = () =>
    act(async () =>
      resolve({
        ok: true,
        comment: { id: 9, author: 'me', authorAvatarUrl: '', body: 'same text', createdAt: '' }
      })
    )
  return { view, finish }
}

it('keeps a late inline comment away from the merge request opened after it', async () => {
  const { view, finish } = await sendOnFirstMergeRequest()
  view.rerender(dialog(null))
  view.rerender(dialog(mergeRequest(2)))
  await writeInlineComment('same text')
  // The second send stays pending, so the first reply must not release its button.
  api.addMRInlineComment.mockReturnValue(new Promise(() => {}))
  fireEvent.click(submitButton())
  expect(api.addMRInlineComment).toHaveBeenLastCalledWith(expect.objectContaining({ iid: 2 }))
  await finish()

  expect((await draftBox()).value).toBe('same text')
  expect(submitButton().disabled).toBe(true)
  openTab(/Conversation/)
  expect(await screen.findByText('No comments yet.')).toBeTruthy()
})

it('keeps text typed while the inline comment is sending', async () => {
  const { finish } = await sendOnFirstMergeRequest()
  fireEvent.change(await draftBox(), { target: { value: 'next comment' } })
  await finish()
  expect((await draftBox()).value).toBe('next comment')
})
