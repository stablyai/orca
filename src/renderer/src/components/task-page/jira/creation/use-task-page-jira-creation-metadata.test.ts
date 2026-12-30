// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { JiraCreateField, JiraIssueType, JiraProject } from '#shared/jira/jira-types'
import {
  normalizeTaskSourceContext,
  type TaskSourceContext
} from '#shared/work-items/task-source-context'
import type { TaskPageGroups } from '../../task-page-groups'
import { useTaskPageJiraCreationMetadata } from './use-task-page-jira-creation-metadata'

const jiraListIssueTypesMock = vi.fn()
const jiraListCreateFieldsMock = vi.fn()

vi.mock('@/runtime/jira/runtime-jira-client', () => ({
  jiraListIssueTypes: (...args: unknown[]) => jiraListIssueTypesMock(...args),
  jiraListCreateFields: (...args: unknown[]) => jiraListCreateFieldsMock(...args)
}))

vi.mock('sonner', () => ({
  toast: { error: vi.fn() }
}))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({ settings: null })
  }
}))

const projectA: JiraProject = { id: 'p-1', key: 'ENG', name: 'Engineering', siteId: 'site-1' }
const projectB: JiraProject = { id: 'p-2', key: 'OPS', name: 'Operations', siteId: 'site-1' }
const taskType: JiraIssueType = { id: 't-1', name: 'Task', subtask: false }
const bugType: JiraIssueType = { id: 't-2', name: 'Bug', subtask: false }

const envField: JiraCreateField = {
  key: 'customfield_env',
  name: 'Environment',
  required: true,
  schema: { type: 'string' }
}

const componentField: JiraCreateField = {
  key: 'customfield_team',
  name: 'Team',
  required: true,
  schema: { type: 'string' }
}

function makeSourceContext(projectId: string, siteId = 'site-1'): TaskSourceContext {
  const context = normalizeTaskSourceContext({
    provider: 'jira',
    projectId,
    hostId: 'local',
    providerIdentity: {
      provider: 'jira',
      siteId,
      siteUrl: `https://${siteId}.example.atlassian.net`
    }
  })
  if (!context) {
    throw new Error('Expected valid Jira task source context')
  }
  return context
}

type HookProps = {
  providerRuntimeContextKey: string
  project: JiraProject
  issueType: JiraIssueType
  sourceContext: TaskSourceContext
}

function useHarness(props: HookProps) {
  const [availableJiraIssueTypes, setAvailableJiraIssueTypes] = useState<JiraIssueType[]>([
    taskType
  ])
  const [jiraIssueTypesLoading, setJiraIssueTypesLoading] = useState(false)
  const [jiraCreateFields, setJiraCreateFields] = useState<JiraCreateField[]>([])
  const [jiraCreateFieldsLoading, setJiraCreateFieldsLoading] = useState(false)
  const [jiraCreateFieldsError, setJiraCreateFieldsError] = useState<string | null>(null)
  const [jiraCreateFieldsRetryNonce, setJiraCreateFieldsRetryNonce] = useState(0)
  const [, setNewJiraIssueTypeId] = useState<string | null>(props.issueType.id)
  const [newJiraIssueCustomFieldValues, setNewJiraIssueCustomFieldValues] = useState<
    Record<string, string>
  >({})

  const groups = {
    providerStatus: {
      providerRuntimeContextKey: props.providerRuntimeContextKey,
      jiraConnected: true
    },
    sourceHosts: {
      jiraTaskSourceContext: props.sourceContext
    },
    jiraCreateOptions: {
      availableJiraIssueTypes,
      setAvailableJiraIssueTypes,
      jiraIssueTypesLoading,
      setJiraIssueTypesLoading,
      jiraCreateFields,
      setJiraCreateFields,
      jiraCreateFieldsLoading,
      setJiraCreateFieldsLoading,
      jiraCreateFieldsError,
      setJiraCreateFieldsError,
      jiraCreateFieldsRetryNonce,
      setJiraCreateFieldsRetryNonce
    },
    newJiraIssue: {
      newJiraIssueOpen: true,
      setNewJiraIssueTypeId,
      setNewJiraIssueCustomFieldValues
    },
    newJiraIssueTarget: {
      newJiraIssueTargetProject: props.project,
      newJiraIssueTargetType: props.issueType
    }
  }
  type MetadataGroups = Pick<
    TaskPageGroups,
    'providerStatus' | 'sourceHosts' | 'jiraCreateOptions' | 'newJiraIssue' | 'newJiraIssueTarget'
  >
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test harness supplies only the fields read by useTaskPageJiraCreationMetadata.
  useTaskPageJiraCreationMetadata(groups as unknown as MetadataGroups)

  return {
    jiraCreateFields,
    jiraCreateFieldsLoading,
    jiraCreateFieldsError,
    newJiraIssueCustomFieldValues,
    setNewJiraIssueCustomFieldValues,
    retryCreateFields: () => setJiraCreateFieldsRetryNonce((n) => n + 1)
  }
}

describe('useTaskPageJiraCreationMetadata create field failures', () => {
  beforeEach(() => {
    jiraListIssueTypesMock.mockReset()
    jiraListCreateFieldsMock.mockReset()
    jiraListIssueTypesMock.mockResolvedValue([taskType, bugType])
  })

  it('preserves loaded fields and typed values on same-target reload failure and clears error on retry', async () => {
    jiraListCreateFieldsMock
      .mockResolvedValueOnce([envField])
      .mockRejectedValueOnce(new Error('temporary network error'))
      .mockResolvedValueOnce([envField])

    const initialProps: HookProps = {
      providerRuntimeContextKey: 'local:jira',
      project: projectA,
      issueType: taskType,
      sourceContext: makeSourceContext('repo-1')
    }

    const { result, rerender } = renderHook((props: HookProps) => useHarness(props), {
      initialProps
    })

    await waitFor(() => {
      expect(result.current.jiraCreateFields).toEqual([envField])
    })

    act(() => {
      result.current.setNewJiraIssueCustomFieldValues({ customfield_env: 'staging' })
    })

    // Same host/site/project/issueType with a fresh sourceContext object triggers reload.
    rerender({
      ...initialProps,
      sourceContext: makeSourceContext('repo-2')
    })

    await waitFor(() => {
      expect(result.current.jiraCreateFieldsError).toBe('Failed to load required Jira fields.')
    })

    expect(result.current.jiraCreateFields).toEqual([envField])
    expect(result.current.newJiraIssueCustomFieldValues).toEqual({ customfield_env: 'staging' })

    act(() => {
      result.current.retryCreateFields()
    })

    await waitFor(() => {
      expect(result.current.jiraCreateFieldsLoading).toBe(false)
      expect(result.current.jiraCreateFieldsError).toBeNull()
    })

    expect(jiraListCreateFieldsMock).toHaveBeenCalledTimes(3)
    expect(result.current.jiraCreateFields).toEqual([envField])
    expect(result.current.newJiraIssueCustomFieldValues).toEqual({ customfield_env: 'staging' })
  })

  it('clears previous target fields and typed values when switching to a different project fails', async () => {
    jiraListCreateFieldsMock
      .mockResolvedValueOnce([envField, componentField])
      .mockRejectedValueOnce(new Error('project B forbidden'))

    const initialProps: HookProps = {
      providerRuntimeContextKey: 'local:jira',
      project: projectA,
      issueType: taskType,
      sourceContext: makeSourceContext('repo-1')
    }

    const { result, rerender } = renderHook((props: HookProps) => useHarness(props), {
      initialProps
    })

    await waitFor(() => {
      expect(result.current.jiraCreateFields).toEqual([envField, componentField])
    })

    act(() => {
      result.current.setNewJiraIssueCustomFieldValues({
        customfield_env: 'prod',
        customfield_team: 'platform'
      })
    })

    rerender({
      ...initialProps,
      project: projectB
    })

    await waitFor(() => {
      expect(result.current.jiraCreateFieldsError).toBe('Failed to load required Jira fields.')
    })

    expect(result.current.jiraCreateFields).toEqual([])
    expect(result.current.newJiraIssueCustomFieldValues).toEqual({})
  })
})
