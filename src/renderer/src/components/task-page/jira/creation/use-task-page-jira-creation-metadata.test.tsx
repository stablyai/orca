// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useTaskPageJiraCreationMetadata } from './use-task-page-jira-creation-metadata'

vi.mock('@/runtime/jira/runtime-jira-client', () => ({
  jiraListIssueTypes: async () => [
    { id: 'task', name: 'Task' },
    { id: 'bug', name: 'Bug' }
  ],
  jiraListCreateFields: async () => [{ key: 'customfield_1', name: 'Steps', required: true }]
}))

afterEach(cleanup)

const project = { id: 'p1', key: 'P', siteId: 's1' }
const bug = { id: 'bug', name: 'Bug' }
const ignore = () => {}
type Form = {
  typeId: string | null
  values: Record<string, string>
  pickType: (id: string) => void
  setValues: (values: Record<string, string>) => void
}
let form: Form

function Host({ settings }: { settings: { activeRuntimeEnvironmentId: null; theme: string } }) {
  const [typeId, setNewJiraIssueTypeId] = useState<string | null>(null)
  const [values, setNewJiraIssueCustomFieldValues] = useState<Record<string, string>>({})
  form = {
    typeId,
    values,
    pickType: setNewJiraIssueTypeId,
    setValues: setNewJiraIssueCustomFieldValues
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields of the page model.
  useTaskPageJiraCreationMetadata({
    settings,
    providerRuntimeContextKey: 'local#0',
    jiraConnected: true,
    jiraTaskSourceContext: null,
    newJiraIssueOpen: true,
    newJiraIssueTargetProject: project,
    newJiraIssueTargetType: bug,
    setNewJiraIssueTypeId,
    setNewJiraIssueCustomFieldValues,
    setAvailableJiraIssueTypes: ignore,
    setJiraIssueTypesLoading: ignore,
    setJiraCreateFields: ignore,
    setJiraCreateFieldsLoading: ignore,
    setJiraCreateFieldsError: ignore
  } as unknown as Parameters<typeof useTaskPageJiraCreationMetadata>[0])
  return null
}

it('keeps the chosen issue type and typed fields when an unrelated setting changes', async () => {
  const view = render(<Host settings={{ activeRuntimeEnvironmentId: null, theme: 'dark' }} />)
  await act(async () => {})
  act(() => {
    form.pickType('bug')
    form.setValues({ customfield_1: 'open the page' })
  })

  view.rerender(<Host settings={{ activeRuntimeEnvironmentId: null, theme: 'light' }} />)
  await act(async () => {})

  expect(form.typeId).toBe('bug')
  expect(form.values).toEqual({ customfield_1: 'open the page' })
})
