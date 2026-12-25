// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import GitLabItemDialog from './GitLabItemDialog'

const api = vi.hoisted(() => ({
  workItemDetails: vi.fn(),
  addMRInlineComment: vi.fn(),
  listAssignableUsers: vi.fn(),
  listLabels: vi.fn(async () => []),
  updateMR: vi.fn(),
  updateMRReviewers: vi.fn()
}))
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
  <GitLabItemDialog
    item={item}
    repoPath="/repo"
    repoId="repo"
    onClose={() => {}}
    onItemChanged={() => {}}
  />
)

const openTab = (name: RegExp) =>
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })

const draftBox = () => screen.findByLabelText<HTMLTextAreaElement>('Inline comment')

async function writeInlineComment(body: string): Promise<void> {
  openTab(/Files/)
  fireEvent.change(await draftBox(), { target: { value: body } })
  fireEvent.change(screen.getByRole('combobox', { name: 'File' }), { target: { value: 'a.ts' } })
  fireEvent.change(screen.getByLabelText('Line'), { target: { value: '1' } })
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

it('sends only the edited fields after a failed save rereads a teammate change', async () => {
  const before = { item: { ...mergeRequest(1), labels: ['bug'] }, body: 'Old text', comments: [] }
  const teammate = {
    ...before,
    item: { ...before.item, title: 'Their title', labels: ['bug', 'urgent'] }
  }
  api.workItemDetails.mockResolvedValueOnce(before).mockResolvedValue(teammate)
  api.updateMR.mockResolvedValue({ ok: false, error: 'offline' })
  render(dialog(mergeRequest(1)))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByDisplayValue('Old text'), { target: { value: 'New text' } })
  fireEvent.change(screen.getByDisplayValue('bug'), { target: { value: 'ready' } })
  const save = async () => {
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save' })))
    return api.updateMR.mock.lastCall?.[0].updates
  }
  await save()
  await screen.findAllByText('urgent')
  expect(await save()).toEqual({
    body: 'New text',
    addLabels: ['ready'],
    removeLabels: ['bug']
  })

  // The failed saves may have landed, so undoing the edits must still reach GitLab.
  fireEvent.change(screen.getByDisplayValue('New text'), { target: { value: 'Old text' } })
  fireEvent.change(screen.getByDisplayValue('ready'), { target: { value: 'bug' } })
  expect(await save()).toEqual({
    body: 'Old text',
    addLabels: ['bug'],
    removeLabels: ['ready']
  })
})

it('adds and removes a reviewer without touching the ones a teammate changed meanwhile', async () => {
  const [ana, ben, dan] = ['ana', 'ben', 'dan'].map((username, index) => ({
    id: index + 1,
    username,
    name: null,
    avatarUrl: ''
  }))
  let onGitLab = [ana]
  api.workItemDetails.mockImplementation(async () => ({
    item: mergeRequest(1),
    body: '',
    comments: [],
    reviewers: onGitLab
  }))
  api.listAssignableUsers.mockResolvedValue([ana, ben, dan])
  api.updateMRReviewers.mockResolvedValue({ ok: false, error: 'offline' })
  render(dialog(mergeRequest(1)))
  fireEvent.click(await screen.findByRole('button', { name: 'Manage' }))
  const click = (name: string) =>
    act(async () => fireEvent.click(screen.getByRole('button', { name })))
  const add = async (key: string) => {
    fireEvent.change(await screen.findByLabelText('Add reviewer'), { target: { value: key } })
    await click('Add')
  }

  onGitLab = [ana, ben]
  await add('id:3')
  expect(api.updateMRReviewers.mock.lastCall?.[0].reviewerIds).toEqual([1, 2, 3])
  onGitLab = [ben, dan]
  await click('Remove reviewer ben')
  expect(api.updateMRReviewers.mock.lastCall?.[0].reviewerIds).toEqual([3])

  // A list that cannot be read must not be written.
  api.workItemDetails.mockResolvedValue(null)
  await click('Remove reviewer dan')
  expect(api.updateMRReviewers).toHaveBeenCalledTimes(2)
})

it('names the detail tab bar for screen readers', async () => {
  api.workItemDetails.mockResolvedValueOnce({ item: mergeRequest(3), body: '', comments: [] })
  render(dialog(mergeRequest(3)))
  expect(await screen.findByRole('tablist', { name: 'Work item' })).toBeTruthy()
})

it('names the editable title, description and labels fields', async () => {
  api.workItemDetails.mockResolvedValueOnce({
    item: { ...mergeRequest(2), labels: ['bug'] },
    body: 'Body text',
    comments: []
  })
  render(dialog(mergeRequest(2)))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  expect(screen.getByLabelText<HTMLInputElement>('Title', { selector: 'input' }).value).toBe('MR 2')
  expect(
    screen.getByLabelText<HTMLTextAreaElement>('Description', { selector: 'textarea' }).value
  ).toBe('Body text')
  expect(screen.getByLabelText<HTMLInputElement>('Labels', { selector: 'input' }).value).toBe('bug')
})
