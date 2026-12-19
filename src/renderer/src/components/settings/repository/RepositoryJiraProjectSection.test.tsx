// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JiraProjectReference } from '../../../../../shared/jira/jira-project-reference'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { RepositoryJiraProjectSection } from './RepositoryJiraProjectSection'

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      repos: [
        {
          id: 'repo-1',
          defaultJiraProject: { id: 'p1', key: 'ORC', name: 'Orca', siteId: 'site-1' }
        }
      ]
    })
  }
}))

vi.mock('../../task-page/jira/project-selection/use-jira-project-inventory', () => ({
  useJiraProjectInventory: () => ({
    projects: [{ id: 'p1', key: 'ORC', name: 'Orca', siteId: 'site-1' }],
    loading: false,
    connected: true,
    error: null
  })
}))

vi.mock('../../task-page/jira/project-selection/jira-project-picker', () => ({
  JiraProjectPicker: ({
    onChange
  }: {
    onChange: (project: JiraProjectReference | null) => void
  }) => (
    <button
      type="button"
      onClick={() => onChange({ id: 'p1', key: 'ORC', name: 'Orca', siteId: 'site-1' })}
    >
      Pick ORC
    </button>
  )
}))

vi.mock('../section-layout/SearchableSetting', () => ({
  SearchableSetting: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const repo: Repo = {
  id: 'repo-1',
  path: '/repo',
  displayName: 'repo',
  badgeColor: '#fff',
  addedAt: 1,
  kind: 'git'
}

afterEach(cleanup)

describe('RepositoryJiraProjectSection re-entry guard', () => {
  it('calls updateRepo only once on synchronous double selection', async () => {
    const pending = deferred<boolean>()
    const updateRepo = vi.fn(() => pending.promise)

    render(<RepositoryJiraProjectSection repo={repo} updateRepo={updateRepo} />)

    const button = screen.getByRole('button', { name: 'Pick ORC' })

    act(() => {
      fireEvent.click(button)
      fireEvent.click(button)
    })

    expect(updateRepo).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve(true)
      await pending.promise
    })
  })
})
