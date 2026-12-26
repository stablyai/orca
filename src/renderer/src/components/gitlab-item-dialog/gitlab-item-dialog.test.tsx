// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
vi.mock('@/lib/editor/monaco/monaco-ui-locale', () => ({
  loadAfterMonacoUiLocale: (load: () => Promise<unknown>) => load()
}))
vi.mock('./gitlab-mr-diff-viewer', () => ({
  GitLabMRDiffViewer: ({ files }: { files: readonly { path: string }[] }) => (
    <div data-testid="gitlab-mr-diff-viewer">{files.map((file) => file.path).join(',')}</div>
  )
}))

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

it('keeps the manual inline comment form working beside the rich diff viewer', async () => {
  api.workItemDetails.mockResolvedValue({
    item: mergeRequest(1),
    body: '',
    comments: [],
    headSha: 'head-sha',
    baseSha: 'base-sha',
    startSha: 'start-sha',
    files: [
      {
        path: 'src/app.ts',
        status: 'modified',
        additions: 2,
        deletions: 1,
        isBinary: false,
        diff: '@@ -4,3 +4,4 @@\n context\n-old\n+new\n+added\n last'
      }
    ]
  })
  api.addMRInlineComment.mockResolvedValue({
    ok: true,
    comment: {
      id: 9,
      author: 'me',
      authorAvatarUrl: '',
      body: 'nit',
      createdAt: '',
      url: '',
      path: 'src/app.ts',
      line: 4
    }
  })
  render(dialog(mergeRequest(1)))
  fireEvent.mouseDown(await screen.findByRole('tab', { name: /Files/ }))
  expect((await screen.findByTestId('gitlab-mr-diff-viewer')).textContent).toBe('src/app.ts')

  fireEvent.change(screen.getByLabelText('File'), { target: { value: 'src/app.ts' } })
  fireEvent.change(screen.getByLabelText('Line'), { target: { value: '4' } })
  const body = screen.getByLabelText('Inline comment')
  fireEvent.change(body, { target: { value: 'nit' } })
  const form = body.parentElement
  if (!form) {
    throw new Error('inline comment form is missing')
  }
  await act(async () => fireEvent.click(within(form).getByRole('button', { name: 'Comment' })))

  await waitFor(() => expect(api.addMRInlineComment).toHaveBeenCalledTimes(1))
  expect(api.addMRInlineComment.mock.calls[0][0]).toMatchObject({
    iid: 1,
    input: {
      body: 'nit',
      path: 'src/app.ts',
      line: 4,
      oldLine: 4,
      baseSha: 'base-sha',
      startSha: 'start-sha',
      headSha: 'head-sha'
    }
  })
})
