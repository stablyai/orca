// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it } from 'vitest'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import {
  deferred,
  flushPromises,
  jiraIssue,
  runtimeMocks,
  StoreBackedWorkspace
} from '../../../__mocks__/jira-issue-workspace-edit-fixture'

it('sends only the labels the user changed, so a label a teammate added stays', async () => {
  const load = deferred<JiraIssue | null>()
  const withTeammate = jiraIssue('Refund', { labels: ['backend', 'security-review'] })
  const saved = jiraIssue('Refund', { labels: ['backend', 'security-review', 'frontend'] })
  runtimeMocks.jiraGetIssueForTarget.mockReturnValueOnce(load.promise).mockResolvedValue(saved)
  runtimeMocks.jiraUpdateIssueForTarget.mockResolvedValue({ ok: true })
  render(
    createElement(StoreBackedWorkspace, { initial: jiraIssue('Refund', { labels: ['backend'] }) })
  )
  const field = screen.getByLabelText<HTMLInputElement>('Labels')
  const save = async (): Promise<void> => {
    fireEvent.click(field.nextElementSibling ?? field)
    await flushPromises()
  }

  fireEvent.change(field, { target: { value: 'backend, frontend' } })
  await act(async () => load.resolve(withTeammate))
  await save()
  expect(field.value).toBe('backend, security-review, frontend')
  await save()

  const requests = runtimeMocks.jiraUpdateIssueForTarget.mock.calls.map(([, , updates]) => updates)
  expect(requests.map(({ labelOperations }) => labelOperations)).toEqual([
    { add: ['frontend'], remove: [] }
  ])
})
