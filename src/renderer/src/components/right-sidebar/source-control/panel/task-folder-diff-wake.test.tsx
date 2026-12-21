// @vitest-environment happy-dom
// A member's diff read may start its stopped WSL distro only for the user's click, Refresh or Retry;
// the remount a status change causes re-reads passively (E9).
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'

const { getTaskFolderMemberDiff } = vi.hoisted(() => ({
  getTaskFolderMemberDiff: vi.fn(
    async (_route: unknown, _args: { wakeWslDistro: boolean }): Promise<{ diff: string }> => {
      throw new Error("WSL distro 'Ubuntu' is not running.")
    }
  )
}))
vi.mock('@/runtime/source-control/git/runtime-task-folder-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTaskFolderMemberDiff
}))

import { TaskFolderRepoCard } from './TaskFolderRepoCard'

const route: TaskFolderSourceControlRoute = {
  target: { kind: 'local' },
  worktreeId: 'task-folder-1',
  hostId: null
}

const repoAt = (statusToken: string): MultiRepoRepositoryStatus => ({
  rootPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\api',
  relativePath: 'api',
  displayName: 'api',
  statusToken,
  branch: 'main',
  upstream: null,
  ahead: 0,
  behind: 0,
  changes: [
    {
      path: 'a.txt',
      indexStatus: ' ',
      worktreeStatus: 'M',
      staged: false,
      unstaged: true,
      untracked: false
    }
  ]
})

const card = (status: string | MultiRepoRepositoryStatus, diffRefresh = 0) => (
  <TaskFolderRepoCard
    route={route}
    repo={typeof status === 'string' ? repoAt(status) : status}
    showIncludeToggle={false}
    included
    onToggleInclude={() => {}}
    defaultExpanded
    diffRefresh={diffRefresh}
    pushDisabled
    onPushAndPr={() => {}}
  />
)

const wakes = () => getTaskFolderMemberDiff.mock.calls.map((call) => call[1].wakeWslDistro)

afterEach(() => {
  cleanup()
  getTaskFolderMemberDiff.mockClear()
})

it('wakes for the opening click and Retry, not for a status-change remount', async () => {
  const view = render(card('t1'))
  fireEvent.click(screen.getByTitle('a.txt'))
  await waitFor(() => expect(wakes()).toEqual([true]))

  view.rerender(card('t2'))
  await waitFor(() => expect(wakes()).toEqual([true, false]))

  fireEvent.click(await screen.findByRole('button', { name: 'Retry diff' }))
  await waitFor(() => expect(wakes()).toEqual([true, false, true]))
})

it('keeps a remount passive when the status hash returns to the clicked one', async () => {
  const view = render(card('t1'))
  fireEvent.click(screen.getByTitle('a.txt'))
  await waitFor(() => expect(wakes()).toEqual([true]))

  view.rerender(card('t2'))
  await waitFor(() => expect(wakes()).toEqual([true, false]))

  view.rerender(card('t1'))
  await waitFor(() => expect(wakes()).toEqual([true, false, false]))
})

it("wakes the open diff once for the panel's Refresh", async () => {
  const view = render(card('t1'))
  fireEvent.click(screen.getByTitle('a.txt'))
  await waitFor(() => expect(wakes()).toEqual([true]))

  view.rerender(card('t1', 1))
  await waitFor(() => expect(wakes()).toEqual([true, true]))

  // Once: a later remount, even back at the refreshed hash, reads passively.
  view.rerender(card('t2', 1))
  await waitFor(() => expect(wakes()).toEqual([true, true, false]))
  view.rerender(card('t1', 1))
  await waitFor(() => expect(wakes()).toEqual([true, true, false, false]))
})

it('ends Refresh intent when a tokenless host drops the selected file', async () => {
  const repo = { ...repoAt(''), statusToken: undefined }
  const view = render(card(repo))
  view.rerender(card(repo, 1))
  fireEvent.click(screen.getByTitle('a.txt'))
  view.rerender(card(repo, 2))
  view.rerender(card({ ...repo, changes: [] }, 2))
  view.rerender(card(repo, 2))
  await waitFor(() => expect(wakes()).toEqual([true, true, false]))
})
