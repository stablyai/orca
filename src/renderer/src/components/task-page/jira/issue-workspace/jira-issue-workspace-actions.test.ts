// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import type { JiraIssue, JiraMutationResult } from '../../../../../../shared/jira/jira-types'
import {
  deferred,
  flushPromises,
  jiraIssue,
  runtimeMocks,
  StoreBackedWorkspace
} from '../../../__mocks__/jira-issue-workspace-edit-fixture'
import { buildJiraBranchName } from './jira-issue-workspace-actions'

describe('buildJiraBranchName', () => {
  it('drops the hyphen left at the end when the title is cut after a word', () => {
    expect(
      buildJiraBranchName({
        key: 'SHOP-482',
        title: 'Mobile app crashes on launch when the saved session token has expired'
      })
    ).toBe('shop-482-mobile-app-crashes-on-launch-when-the-saved-session')
  })

  it('folds accented letters the way the workspace name does', () => {
    expect(buildJiraBranchName({ key: 'ABC-12', title: 'Café menu crash' })).toBe(
      'abc-12-cafe-menu-crash'
    )
  })
})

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

it('sends the removal of a label that was still being added', async () => {
  const request = deferred<JiraMutationResult>()
  const saved = jiraIssue('Refund', { labels: ['backend', 'frontend'] })
  runtimeMocks.jiraGetIssueForTarget.mockResolvedValue(saved)
  runtimeMocks.jiraUpdateIssueForTarget
    .mockReturnValueOnce(request.promise)
    .mockResolvedValue({ ok: true })
  render(
    createElement(StoreBackedWorkspace, { initial: jiraIssue('Refund', { labels: ['backend'] }) })
  )
  const field = screen.getByLabelText<HTMLInputElement>('Labels')
  const saveButton = field.nextElementSibling ?? field

  fireEvent.change(field, { target: { value: 'backend, frontend' } })
  fireEvent.click(saveButton)
  fireEvent.change(field, { target: { value: 'backend' } })
  await act(async () => request.resolve({ ok: true }))
  await flushPromises()
  fireEvent.click(saveButton)
  await flushPromises()

  const requests = runtimeMocks.jiraUpdateIssueForTarget.mock.calls.map(([, , updates]) => updates)
  expect(requests.map(({ labelOperations }) => labelOperations)).toEqual([
    { add: ['frontend'], remove: [] },
    { add: [], remove: ['frontend'] }
  ])
})
