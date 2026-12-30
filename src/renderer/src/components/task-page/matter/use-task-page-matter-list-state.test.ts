// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { MatterIssue } from '#shared/matter/matter-types'

const matterListIssues = vi.fn()
vi.mock('@/runtime/matter/runtime-matter-client', () => ({
  matterListIssues: (...args: unknown[]) => matterListIssues(...args),
  matterListProjects: async () => ({ ok: true, projects: [] }),
  matterListMembers: async () => ({ ok: true, members: [] }),
  matterGetIssue: async () => ({ ok: true, issue: null, activity: { items: [] } }),
  matterCreateIssue: async () => ({ ok: false, error: 'unused' }),
  matterUpdateIssue: async () => ({ ok: false, error: 'unused' }),
  matterUpdateContent: async () => ({ ok: false, error: 'unused' }),
  matterSetStatus: async () => ({ ok: false, error: 'unused' }),
  matterSetAssignees: async () => ({ ok: false, error: 'unused' })
}))
vi.mock('../use-task-search-debounced-apply', () => ({
  useTaskSearchDebouncedApply: () => undefined
}))
import { useTaskPageMatterListState } from './use-task-page-matter-list-state'

function makeIssue(id: string, title: string): MatterIssue {
  return {
    id,
    workspaceId: 'ws-1',
    title,
    status: 'todo',
    state: 'open',
    issueType: 'task',
    areas: [],
    labels: [],
    assignees: [],
    rev: 1,
    contentRev: 1,
    url: `http://matter.local:3211/?issue=${id}`,
    createdAt: 1,
    updatedAt: 2
  }
}

const groups = {
  providerStatus: { matterConnected: true },
  sourceState: { taskSource: 'matter' },
  sourceHosts: { matterTaskSourceContext: null },
  resumeState: { taskResumeApplied: true }
}

beforeEach(() => {
  matterListIssues.mockReset()
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test supplies only the groups the hook reads.
const matterGroups = groups as Parameters<typeof useTaskPageMatterListState>[0]

it('drops a superseded list response so a slow older page cannot replace the newer project list', async () => {
  const replies: ((value: unknown) => void)[] = []
  matterListIssues.mockImplementation(() => new Promise((resolve) => replies.push(resolve)))
  const { result } = renderHook(() => useTaskPageMatterListState(matterGroups))
  await waitFor(() => expect(replies).toHaveLength(1))

  act(() => result.current.matterList.setProjectId('PRJ-2'))
  await waitFor(() => expect(replies).toHaveLength(2))

  // Newer request settles first, then the stale one arrives with older data.
  await act(async () =>
    replies[1]({
      ok: true,
      issues: [makeIssue('ISS-2', 'Newer')],
      hasMore: false,
      nextCursor: null
    })
  )
  await act(async () =>
    replies[0]({ ok: true, issues: [makeIssue('ISS-1', 'Stale')], hasMore: true, nextCursor: 'c1' })
  )
  expect(result.current.matterList.issues.map((issue) => issue.id)).toEqual(['ISS-2'])
  expect(result.current.matterList.hasMore).toBe(false)
})
