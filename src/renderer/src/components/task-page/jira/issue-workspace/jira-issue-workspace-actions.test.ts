// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { expect, it } from 'vitest'
import type { JiraIssue, JiraMutationResult } from '../../../../../../shared/jira/jira-types'
import type { JiraCommentResult } from '#shared/rpc-contract/jira/jira-rpc-results'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  deferred,
  editState,
  flushPromises,
  initialSource,
  jiraIssue,
  runtimeMocks,
  StoreBackedWorkspace
} from '../../../__mocks__/jira-issue-workspace-edit-fixture'
// Must follow the fixture, which mocks its modules.
import JiraIssueWorkspace from './JiraIssueWorkspace'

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

it('keeps an unsaved title for the next visit unless Jira has a newer one', async () => {
  const preview = (issue: JiraIssue | null) =>
    createElement(
      TooltipProvider,
      null,
      createElement(JiraIssueWorkspace, {
        issue,
        sourceContext: initialSource,
        onUse: () => {},
        onClose: () => {}
      })
    )
  const { rerender } = render(preview(jiraIssue('Old title')))
  const visit = async (issue: JiraIssue): Promise<string> => {
    rerender(preview(null))
    rerender(preview(issue))
    await flushPromises()
    return screen.getByLabelText<HTMLInputElement>('Title').value
  }
  const type = (value: string): void => {
    fireEvent.change(screen.getByLabelText('Title'), { target: { value } })
  }
  await flushPromises()

  type('Typed title')
  expect(await visit(jiraIssue('Old title'))).toBe('Typed title')

  const refused = deferred<JiraMutationResult>()
  runtimeMocks.jiraUpdateIssueForTarget.mockReturnValueOnce(refused.promise)
  fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'Enter' })
  rerender(preview(null))
  await act(async () => refused.resolve({ ok: false, error: 'offline' }))
  expect(await visit(jiraIssue('Old title'))).toBe('Typed title')

  editState.serverTitle = 'Newer title'
  expect(await visit(jiraIssue('Old title'))).toBe('Newer title')

  type('Second title')
  runtimeMocks.jiraUpdateIssueForTarget.mockResolvedValueOnce({ ok: true })
  editState.serverTitle = 'Second title'
  fireEvent.keyDown(screen.getByLabelText('Title'), { key: 'Enter' })
  await flushPromises()
  editState.serverTitle = 'Newer title'
  expect(await visit(jiraIssue('Newer title'))).toBe('Newer title')
  expect(
    runtimeMocks.jiraUpdateIssueForTarget.mock.calls.map(([, , updates]) => updates.title)
  ).toEqual(['Typed title', 'Second title'])
})
