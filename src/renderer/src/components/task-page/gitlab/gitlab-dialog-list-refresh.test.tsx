// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { expect, it, vi } from 'vitest'
import type { GitLabWorkItem } from '../../../../../shared/gitlab/gitlab-types'
import { TaskPageGitLabDialog } from './Dialog'
import { useTaskPageGitLabLoading } from './use-task-page-gitlab-loading'

const api = vi.hoisted(() => ({
  listMRs: vi.fn(),
  mergeMR: vi.fn(),
  workItemDetails: vi.fn()
}))
vi.mock('@/runtime/repository-gitlab/gitlab-owner-api', () => ({ gitLabApiFor: () => api }))

const mergeRequest: GitLabWorkItem = {
  id: 'gitlab-mr-1',
  type: 'mr',
  number: 1,
  title: 'Fix login',
  state: 'opened',
  url: '',
  labels: [],
  updatedAt: '',
  author: null,
  repoId: 'repo'
}
const repo = { id: 'repo', path: '/repo', displayName: 'repo' }
const selectedRepos = [repo]
const noHosts = new Set<string>()
const noop = (): void => {}

function GitLabTasks(): React.JSX.Element {
  const [gitlabItems, setGitlabItems] = useState<GitLabWorkItem[]>([])
  const [gitlabListQueryKey, setGitlabListQueryKey] = useState<string | null>(null)
  const [gitlabRefreshNonce, setGitlabRefreshNonce] = useState(0)
  const [dialogOpen, setDialogOpen] = useState(true)
  const model = useTaskPageGitLabLoading({
    selectedRepos,
    selectedReposKey: 'repo',
    primaryRepo: repo,
    taskSource: 'gitlab',
    gitlabView: 'mrs',
    activeGitlabFilter: 'opened',
    gitlabMRInvolvement: null,
    appliedGitlabSearch: '',
    gitlabItems,
    setGitlabItems,
    gitlabListQueryKey,
    setGitlabListQueryKey,
    gitlabRefreshNonce,
    setGitlabRefreshNonce,
    setGitlabLoading: noop,
    setGitlabError: noop,
    unreachableTaskSourceHostIds: noHosts,
    recheckUnreachableTaskSourceHosts: noop,
    gitlabDialogItem: dialogOpen ? mergeRequest : null,
    gitlabDialogRepo: repo,
    gitlabDialogSourceContext: null,
    closeGitLabDialog: () => setDialogOpen(false)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook and dialog read only these fields.
  } as unknown as Parameters<typeof useTaskPageGitLabLoading>[0] &
    Parameters<typeof TaskPageGitLabDialog>[0]['model'])
  return (
    <>
      <p>Open: {model.gitlabItems.map((item) => item.title).join()}</p>
      <TaskPageGitLabDialog model={model} />
    </>
  )
}

it('drops a merged request from the open list when the dialog was closed before the merge ended', async () => {
  const merge = Promise.withResolvers<{ ok: true }>()
  api.listMRs.mockResolvedValueOnce({ items: [mergeRequest] }).mockResolvedValue({ items: [] })
  api.mergeMR.mockReturnValue(merge.promise)
  api.workItemDetails.mockResolvedValue({ item: mergeRequest, body: '', comments: [] })
  render(<GitLabTasks />)
  expect(await screen.findByText('Open: Fix login')).toBeTruthy()

  fireEvent.click(await screen.findByRole('button', { name: 'Merge' }))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => merge.resolve({ ok: true }))

  expect(await screen.findByText('Open:')).toBeTruthy()
})
