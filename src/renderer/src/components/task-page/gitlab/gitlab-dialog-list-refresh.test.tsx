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
const otherRequest: GitLabWorkItem = { ...mergeRequest, id: 'gitlab-mr-2', title: 'Add docs' }
const repo = { id: 'repo', path: '/repo', displayName: 'repo' }
const twin = { ...repo, executionHostId: 'runtime:twin' }
const other = { id: 'other', path: '/other', displayName: 'other' }
let selectedRepos: { id: string; path: string; displayName: string; executionHostId?: string }[] = [
  repo,
  other
]
const noHosts = new Set<string>()
const noop = (): void => {}

function GitLabTasks({ changes }: { changes?: Map<string, number> }): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const [gitlabItems, setGitlabItems] = useState<GitLabWorkItem[]>([])
  const [gitlabListQueryKey, setGitlabListQueryKey] = useState<string | null>(null)
  const [gitlabReloads, setGitlabReloads] = useState({ user: 0, itemsChanged: 0 })
  const [dialogOpen, setDialogOpen] = useState(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook and dialog read only these fields.
  const model = useTaskPageGitLabLoading({
    selectedRepos,
    selectedReposKey: 'repo,other',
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
    gitlabReloads: changes ? { user: 0, itemsChanged: 2, changedRepos: changes } : gitlabReloads,
    setGitlabReloads,
    setGitlabLoading: noop,
    setGitlabError: setError,
    unreachableTaskSourceHostIds: noHosts,
    recheckUnreachableTaskSourceHosts: noop,
    gitlabDialogItem: !changes && dialogOpen ? mergeRequest : null,
    gitlabDialogRepo: repo,
    gitlabDialogSourceContext: null,
    closeGitLabDialog: () => setDialogOpen(false)
  } as unknown as Parameters<typeof useTaskPageGitLabLoading>[0] &
    Parameters<typeof TaskPageGitLabDialog>[0]['model'])
  return (
    <>
      {error && <p>{error}</p>}
      <p>Open: {model.gitlabItems.map((item) => item.title).join()}</p>
      <TaskPageGitLabDialog model={model} />
    </>
  )
}

it('passively drops a merged request from both twin hosts, not rereading another project', async () => {
  selectedRepos = [repo, twin, other]
  const merge = Promise.withResolvers<{ ok: true }>()
  api.listMRs
    .mockResolvedValueOnce({ items: [mergeRequest] })
    .mockResolvedValueOnce({ items: [mergeRequest] })
    .mockResolvedValueOnce({ items: [otherRequest] })
    .mockResolvedValue({ items: [] })
  api.mergeMR.mockReturnValue(merge.promise)
  api.workItemDetails.mockResolvedValue({ item: mergeRequest, body: '', comments: [] })
  render(<GitLabTasks />)
  expect(await screen.findByText('Open: Fix login,Fix login,Add docs')).toBeTruthy()

  fireEvent.click(await screen.findByRole('button', { name: 'Merge' }))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  await act(async () => merge.resolve({ ok: true }))

  expect(await screen.findByText('Open: Add docs')).toBeTruthy()
  expect(api.listMRs.mock.calls.map(([args]) => args.wakeWslDistro)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
    undefined
  ])
})

it('keeps each repo’s previous rows once when batched changes both fail', async () => {
  selectedRepos = [repo, other]
  api.listMRs
    .mockReset()
    .mockResolvedValueOnce({ items: [mergeRequest] })
    .mockResolvedValueOnce({ items: [otherRequest] })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ items: [], error: { message: 'unavailable' } })
  const view = render(<GitLabTasks />)
  await screen.findByText('Open: Fix login,Add docs')
  const changes = new Map<string, number>([
    ['repo', 1],
    ['other', 2]
  ])
  await act(async () => view.rerender(<GitLabTasks changes={changes} />))
  expect(api.listMRs).toHaveBeenCalledTimes(4)
  expect(screen.getByText('Open: Fix login,Add docs')).toBeTruthy()
})

it('retains the skipped repo’s failure when the last visible row disappears', async () => {
  selectedRepos = [repo, other]
  api.listMRs
    .mockReset()
    .mockResolvedValueOnce({ items: [mergeRequest] })
    .mockResolvedValueOnce({ items: [], error: { message: 'Other offline' } })
    .mockResolvedValueOnce({ items: [] })
  const view = render(<GitLabTasks />)
  await screen.findByText('Open: Fix login')
  view.rerender(<GitLabTasks changes={new Map([['repo', 2]])} />)
  expect(await screen.findByText('Other offline')).toBeTruthy()
})
