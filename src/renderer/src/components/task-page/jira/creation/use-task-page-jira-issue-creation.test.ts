// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { useCallback, useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import { useTaskPageJiraListEffects } from '../listing/use-task-page-jira-list-effects'
import { useTaskPageJiraIssueCreation } from './use-task-page-jira-issue-creation'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks read only these issue fields.
const created = { key: 'P-2', title: 'New', siteId: 's1' } as JiraIssue

vi.mock('@/runtime/jira/runtime-jira-user-fields-client', () => ({
  jiraCreateIssue: async () => ({ ok: true, key: 'P-2' })
}))
vi.mock('@/runtime/jira/runtime-jira-client', () => ({ jiraGetIssue: async () => created }))

afterEach(cleanup)

const ignore = () => {}
const none: never[] = []

it('keeps a created issue open when the refreshed list does not include it', async () => {
  const lists: ((issues: JiraIssue[]) => void)[] = []
  const listJiraIssues = () =>
    new Promise<JiraIssue[]>((resolve) => {
      lists.push(resolve)
    })
  const { result, rerender } = renderHook(
    ({ jiraConnected }) => {
      const [jiraIssues, setJiraIssues] = useState<JiraIssue[]>([])
      const [jiraRefreshNonce, setJiraRefreshNonce] = useState(0)
      const [selectedJiraIssueKey, setSelectedJiraIssueKey] = useState<string | null>(null)
      const [selectedJiraIssueFallback, setSelectedJiraIssueFallback] = useState<JiraIssue | null>(
        null
      )
      const setSelectedJiraIssue = useCallback((issue: JiraIssue | null) => {
        setSelectedJiraIssueKey(issue?.key ?? null)
        setSelectedJiraIssueFallback(issue)
      }, [])
      const model = {
        taskSource: 'jira',
        taskResumeApplied: true,
        jiraConnected,
        jiraHasWorkspace: false,
        jiraTaskSourceContext: null,
        jiraTaskSourceScopeKey: 'local',
        accountBackedTaskSourceHostId: 'local',
        selectedJiraSiteId: 's1',
        activeJiraPreset: 'assigned',
        jiraSearchInput: '',
        appliedJiraSearch: '',
        jiraSearchPersistReadyRef: useRef(false),
        jiraSavedFilters: none,
        selectedJiraStatuses: none,
        listJiraIssues,
        jiraRefreshNonce,
        setJiraRefreshNonce,
        displayedJiraIssues: jiraIssues,
        setJiraIssues,
        selectedJiraIssueKey,
        setSelectedJiraIssueKey,
        selectedJiraIssueFallback,
        setSelectedJiraIssueFallback,
        setSelectedJiraIssue,
        providerRuntimeContextKey: 'local#0',
        providerRuntimeContextKeyRef: useRef('local#0'),
        newJiraIssueTitle: 'New',
        newJiraIssueBody: '',
        newJiraIssueTargetProject: { id: 'p1', key: 'P', siteId: 's1' },
        newJiraIssueTargetType: { id: 'task', name: 'Task' },
        newJiraIssueCustomFieldValues: {},
        jiraCreateFields: none,
        visibleJiraCreateFields: none,
        setTaskResumeState: ignore,
        setAppliedJiraSearch: ignore,
        setJiraLoading: ignore,
        setJiraError: ignore,
        setJiraErrorDetailsOpen: ignore,
        setJiraJqlRejection: ignore,
        setJiraStatusCatalog: ignore,
        setJiraProjectStatusOrder: ignore,
        setNewJiraIssueOpen: ignore,
        setNewJiraIssueTitle: ignore,
        setNewJiraIssueBody: ignore,
        setNewJiraIssueCustomFieldValues: ignore,
        setNewJiraIssueAssignee: ignore,
        setNewJiraIssueSubmitting: ignore,
        discardNewJiraIssueDraft: ignore
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks read only these fields of the page model.
      useTaskPageJiraListEffects(
        model as unknown as Parameters<typeof useTaskPageJiraListEffects>[0]
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks read only these fields of the page model.
      const { handleCreateNewJiraIssue } = useTaskPageJiraIssueCreation(
        model as unknown as Parameters<typeof useTaskPageJiraIssueCreation>[0]
      )
      return { handleCreateNewJiraIssue, jiraIssues, selectedJiraIssueKey }
    },
    { initialProps: { jiraConnected: true } }
  )
  await act(async () => lists[0]!([]))

  await act(() => result.current.handleCreateNewJiraIssue())
  expect(lists).toHaveLength(2)
  expect(result.current.selectedJiraIssueKey).toBe('P-2')

  // The "assigned" list leaves out an issue created without an assignee.
  await act(async () => lists[1]!([]))
  expect(result.current.jiraIssues).toEqual([])
  expect(result.current.selectedJiraIssueKey).toBe('P-2')

  rerender({ jiraConnected: false })
  expect(result.current.selectedJiraIssueKey).toBeNull()
})
