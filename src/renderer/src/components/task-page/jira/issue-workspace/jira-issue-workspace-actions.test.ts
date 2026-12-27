// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it } from 'vitest'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import type { JiraCommentResult } from '#shared/rpc-contract/jira/jira-rpc-results'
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

it('saves a typed title when the issue preview closes', async () => {
  runtimeMocks.jiraUpdateIssueForTarget.mockResolvedValue({ ok: true })
  render(createElement(StoreBackedWorkspace, { initial: jiraIssue('Old title') }))
  const field = screen.getByLabelText<HTMLInputElement>('Title')

  fireEvent.change(field, { target: { value: 'New title' } })
  fireEvent.click(screen.getByRole('button', { name: 'Close Jira issue preview' }))
  await flushPromises()

  expect(
    runtimeMocks.jiraUpdateIssueForTarget.mock.calls.map(([, , updates]) => updates)
  ).toContainEqual(expect.objectContaining({ title: 'New title' }))
})

it('keeps an unsent comment with its own issue until Jira has taken it', async () => {
  const refused = deferred<JiraCommentResult>()
  const taken = deferred<JiraCommentResult>()
  runtimeMocks.jiraAddIssueCommentForTarget
    .mockReturnValueOnce(refused.promise)
    .mockReturnValueOnce(taken.promise)
  const issue = (key: string) =>
    createElement(StoreBackedWorkspace, { key, initial: jiraIssue('Refund', { key }) })
  const { rerender } = render(issue('ENG-1'))
  const field = (): HTMLTextAreaElement => screen.getByLabelText('Add a Jira comment...')
  const send = (): void => {
    fireEvent.click(field().nextElementSibling ?? field())
  }

  fireEvent.change(field(), { target: { value: 'It fails on staging too' } })
  send()
  rerender(issue('ENG-2'))
  expect(field().value).toBe('')
  await act(async () => refused.resolve({ ok: false, error: 'offline' }))
  rerender(issue('ENG-1'))
  expect(field().value).toBe('It fails on staging too')

  send()
  rerender(issue('ENG-2'))
  await act(async () => taken.resolve({ ok: true, id: 'comment-1' }))
  rerender(issue('ENG-1'))
  expect(field().value).toBe('')
})
