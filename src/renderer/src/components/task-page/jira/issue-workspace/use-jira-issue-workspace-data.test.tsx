// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import {
  deferred,
  flushPromises,
  jiraIssue,
  runtimeMocks,
  saveTitle,
  StoreBackedWorkspace
} from '../../../__mocks__/jira-issue-workspace-edit-fixture'

it('keeps typed text and refreshes untouched fields when the issue load ends', async () => {
  const load = deferred<JiraIssue | null>()
  const secondLoad = deferred<JiraIssue | null>()
  runtimeMocks.jiraGetIssueForTarget
    .mockReturnValueOnce(load.promise)
    .mockReturnValueOnce(secondLoad.promise)
  const listed = jiraIssue('Old title', { labels: ['bug'] })
  const fresh = jiraIssue('Fresh title', { labels: ['bug', 'urgent'] })

  const first = render(<StoreBackedWorkspace initial={listed} />)
  fireEvent.change(screen.getByDisplayValue('Old title'), { target: { value: 'My title' } })
  await act(async () => load.resolve(fresh))
  await flushPromises()
  expect(screen.queryByDisplayValue('My title')).not.toBeNull()
  expect(screen.queryByDisplayValue('bug, urgent')).not.toBeNull()
  first.unmount()

  render(<StoreBackedWorkspace initial={listed} />)
  fireEvent.change(screen.getByDisplayValue('bug'), { target: { value: 'bug, backend' } })
  await act(async () => secondLoad.resolve(fresh))
  await flushPromises()
  expect(screen.queryByDisplayValue('bug, backend')).not.toBeNull()
  expect(screen.queryByDisplayValue('Fresh title')).not.toBeNull()
})

it('keeps the typed title when Jira refuses the save', async () => {
  runtimeMocks.jiraUpdateIssueForTarget.mockResolvedValue({ ok: false, error: 'No permission' })
  render(<StoreBackedWorkspace initial={jiraIssue('Old title')} />)
  await flushPromises()

  saveTitle('Old title', 'My title')
  await flushPromises()

  expect(screen.queryAllByRole('heading', { name: 'Old title' })).not.toHaveLength(0)
  expect(screen.queryByDisplayValue('My title')).not.toBeNull()
})
