// @vitest-environment happy-dom
import { fireEvent, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { TaskFolderRepoCard } from './TaskFolderRepoCard'

vi.mock('./TaskFolderInlineDiff', () => ({ TaskFolderInlineDiff: () => null }))

// #75632 replayed every card on Refresh even without a selected diff.
it('avoids replaying unselected cards and rebuilding selected rows twice on Refresh', () => {
  let renders = 0
  const Card = new Proxy(TaskFolderRepoCard, {
    apply(target, receiver, args) {
      renders++
      return Reflect.apply(target, receiver, args)
    }
  })
  const change = {
    path: 'a.txt',
    indexStatus: ' ',
    worktreeStatus: 'M',
    staged: false,
    unstaged: true,
    untracked: false
  }
  let visits = 0
  const changes = [change]
  Object.defineProperty(changes, 0, {
    get() {
      visits++
      return change
    }
  })
  const repo = {
    rootPath: '/task/api',
    relativePath: 'api',
    displayName: 'api',
    statusToken: 't1',
    branch: 'main',
    upstream: null,
    ahead: 0,
    behind: 0,
    changes
  }
  const card = (diffRefresh: number) => (
    <Card
      route={{ target: { kind: 'local' }, worktreeId: 'task', hostId: null }}
      repo={repo}
      showIncludeToggle={false}
      included
      onToggleInclude={() => {}}
      defaultExpanded
      diffRefresh={diffRefresh}
      pushDisabled
      onPushAndPr={() => {}}
    />
  )
  const view = render(card(0))
  renders = 0
  view.rerender(card(1))
  expect(renders).toBe(1)
  fireEvent.click(view.getByTitle('a.txt'))
  visits = 0
  view.rerender(card(2))
  expect(visits).toBe(1)
  view.unmount()
})
