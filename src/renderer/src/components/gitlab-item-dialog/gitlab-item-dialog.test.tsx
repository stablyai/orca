// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitLabWorkItem } from '../../../../shared/gitlab/gitlab-types'
import GitLabItemDialog from './GitLabItemDialog'

const api = vi.hoisted(() => ({
  workItemDetails: vi.fn(),
  addMRInlineComment: vi.fn(),
  listLabels: vi.fn(async () => []),
  updateMR: vi.fn()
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
