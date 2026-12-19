// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  LinearTeam,
  LinearWorkflowState
} from '../../../../../../shared/linear/workspace-types'
import { useTaskPageLinearCreationState } from './use-task-page-linear-creation-state'
import { useTaskPageLinearIssueCreation } from './use-task-page-linear-issue-creation'
import type { TaskPageLinearProjectCreationModel } from './use-task-page-linear-project-creation'

const states = vi.hoisted(() => new Map<string, Promise<LinearWorkflowState[]>>())
const sent = vi.hoisted(
  (): {
    teamId: string
    stateId?: string
    priority?: number
    assigneeId?: string | null
    projectId?: string | null
  }[] => []
)
vi.mock('@/runtime/linear/runtime-linear-project-client', () => ({
  linearTeamStates: (_settings: unknown, teamId: string) => states.get(teamId),
  linearTeamLabels: async () => [],
  linearTeamMembers: async () => [],
  linearListProjects: async () => ({ items: [] })
}))
vi.mock('@/runtime/linear/runtime-linear-issue-client', () => ({
  linearCreateIssue: async (
    _settings: unknown,
    input: {
      teamId: string
      stateId?: string
      priority?: number
      assigneeId?: string | null
      projectId?: string | null
    }
  ) => {
    sent.push(input)
    return { ok: false, error: 'stop' }
  }
}))
vi.mock('@/components/contextual-tours/use-contextual-tour', () => ({
  useContextualTour: () => {}
}))

const todo = (id: string): LinearWorkflowState => ({
  id,
  name: 'Todo',
  type: 'unstarted',
  color: '#000',
  position: 0
})
const teams: LinearTeam[] = [
  { id: 'A', name: 'A', key: 'A', workspaceId: 'w' },
  { id: 'B', name: 'B', key: 'B', workspaceId: 'w' }
]
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the creation hooks read only these fields; the full page model is not needed here.
const model = {
  settings: null,
  linearConnected: true,
  selectedLinearWorkspaceId: 'w',
  linearTaskSourceContext: null,
  availableTeams: teams,
  providerRuntimeContextKey: 'local',
  providerRuntimeContextKeyRef: { current: 'local' },
  linearSelectionRequest: {},
  setSelectedLinearIssue: () => {},
  setLinearRefreshNonce: () => {},
  selectedLinearProject: null
} as unknown as TaskPageLinearProjectCreationModel

beforeEach(() => {
  sent.length = 0
  states.clear()
})

it('sends a status of the new team after the user switches teams', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  let resolveTeamB!: (value: LinearWorkflowState[]) => void
  states.set('B', new Promise((resolve) => (resolveTeamB = resolve)))
  const { result } = renderHook(() =>
    useTaskPageLinearIssueCreation({ ...model, ...useTaskPageLinearCreationState(model) })
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))

  // Team A's states stay rendered for one pass after the switch, while team B's are in flight.
  act(() => result.current.setNewLinearIssueTeamId('B'))
  await act(() => result.current.handleCreateNewLinearIssue())
  await act(async () => resolveTeamB([todo('b-todo')]))
  await waitFor(() => expect(result.current.newLinearStates.data[0]?.id).toBe('b-todo'))
  await act(() => result.current.handleCreateNewLinearIssue())

  // While team B's states load, no status is sent, so Linear uses team B's default.
  expect(sent.map(({ teamId, stateId }) => [teamId, stateId])).toEqual([
    ['B', undefined],
    ['B', 'b-todo']
  ])
})

it('omits untouched picker defaults and sends explicit clear overrides', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  const { result } = renderHook(() =>
    useTaskPageLinearIssueCreation({ ...model, ...useTaskPageLinearCreationState(model) })
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))

  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).not.toHaveProperty('priority')
  expect(sent[0]).not.toHaveProperty('assigneeId')
  expect(sent[0]).not.toHaveProperty('projectId')

  act(() => {
    result.current.setNewLinearIssuePriority(0)
    result.current.setNewLinearIssueAssigneeId(null)
    result.current.setNewLinearIssueProjectId(null)
  })
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[1]).toMatchObject({
    priority: 0,
    assigneeId: null,
    projectId: null
  })
})
