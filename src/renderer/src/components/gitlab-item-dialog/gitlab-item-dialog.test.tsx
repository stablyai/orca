// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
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
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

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

it('shows an error when GitLab cannot load reviewer options', async () => {
  api.workItemDetails.mockResolvedValue({
    item: mergeRequest(1),
    body: '',
    comments: [],
    reviewers: []
  })
  api.listAssignableUsers.mockRejectedValue(new Error('members unavailable'))
  render(dialog(mergeRequest(1)))
  const manage = await screen.findByRole('button', { name: 'Manage' })
  await act(async () => fireEvent.click(manage))
  expect(toast.error).toHaveBeenCalledWith('members unavailable')
})
