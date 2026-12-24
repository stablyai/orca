// @vitest-environment happy-dom
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type {
  LinearTeam,
  LinearWorkflowState
} from '../../../../../../shared/linear/workspace-types'
import { clearLinearMetadataCache } from '@/lib/work-items/linear/linear-metadata-stores'
import { useTaskPageLinearCreationState } from './use-task-page-linear-creation-state'
import { useTaskPageLinearIssueCreation } from './use-task-page-linear-issue-creation'
import { TaskPageLinearIssueAttributes } from './IssueAttributes'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import type { TaskPageLinearProjectCreationModel } from './use-task-page-linear-project-creation'
import {
  completeLinearIssueForm,
  handoffLinearIssueForm,
  linearIssueFormSignature,
  type LinearIssueForm
} from '@/components/task-page/creation/use-task-creation-draft-retention'
import { useAppStore } from '@/store/index'

const states = vi.hoisted(() => new Map<string, Promise<LinearWorkflowState[]>>())
const sent = vi.hoisted(
  (): {
    teamId: string
    description?: string
    stateId?: string
    priority?: number
    assigneeId?: string | null
    projectId?: string | null
    labelIds?: string[]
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
      description?: string
      stateId?: string
      priority?: number
      assigneeId?: string | null
      projectId?: string | null
      labelIds?: string[]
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
  clearLinearMetadataCache()
  useAppStore.getState().clearNewLinearIssueDraft()
})

it('omits the auto-selected status of the new team when the user has not chosen one', async () => {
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
  expect(result.current.newLinearIssueStateTouched).toBe(false)

  // Team A's states stay rendered for one pass after the switch, while team B's are in flight.
  act(() => result.current.setNewLinearIssueTeamId('B'))
  expect(result.current.newLinearIssueAssigneeId).toBeUndefined()
  expect(result.current.newLinearIssueProjectId).toBeUndefined()
  expect(result.current.newLinearIssuePriority).toBeNull()
  await act(() => result.current.handleCreateNewLinearIssue())
  await act(async () => resolveTeamB([todo('b-todo')]))
  await waitFor(() => expect(result.current.newLinearStates.data[0]?.id).toBe('b-todo'))
  await act(() => result.current.handleCreateNewLinearIssue())

  // The picker shows team B's default status, but untouched selections never override the template.
  expect(sent.map(({ teamId, stateId }) => [teamId, stateId])).toEqual([
    ['B', undefined],
    ['B', undefined]
  ])
})

it('sends the displayed auto-selected status when the user explicitly clicks it', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  const { result } = renderHook(() =>
    useTaskPageLinearIssueCreation({ ...model, ...useTaskPageLinearCreationState(model) })
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))

  act(() => result.current.setNewLinearIssueStateId('a-todo'))
  expect(result.current.newLinearIssueStateTouched).toBe(true)
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).toMatchObject({ stateId: 'a-todo' })
})

it('omits untouched picker defaults and sends explicit overrides', async () => {
  states.set('A', Promise.resolve([todo('a-todo'), { ...todo('a-doing'), type: 'started' }]))
  const { result } = renderHook(() =>
    useTaskPageLinearIssueCreation({ ...model, ...useTaskPageLinearCreationState(model) })
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))

  expect(result.current.newLinearIssueAssigneeId).toBeUndefined()
  expect(result.current.newLinearIssueProjectId).toBeUndefined()
  expect(result.current.newLinearIssuePriority).toBeNull()
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).not.toHaveProperty('stateId')
  expect(sent[0]).not.toHaveProperty('priority')
  expect(sent[0]).not.toHaveProperty('assigneeId')
  expect(sent[0]).not.toHaveProperty('projectId')
  expect(sent[0]).not.toHaveProperty('labelIds')
  expect(sent[0]).not.toHaveProperty('description')

  act(() => {
    result.current.setNewLinearIssueStateId('a-doing')
    result.current.setNewLinearIssuePriority(0)
    result.current.setNewLinearIssueAssigneeId(null)
    result.current.setNewLinearIssueProjectId(null)
    result.current.setNewLinearIssueLabelIds(['label-1'])
  })
  expect(result.current.newLinearIssueStateId).toBe('a-doing')
  expect(result.current.newLinearIssueStateTouched).toBe(true)
  expect(result.current.newLinearIssueAssigneeId).toBeNull()
  expect(result.current.newLinearIssueProjectId).toBeNull()
  expect(result.current.newLinearIssuePriority).toBe(0)
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[1]).toMatchObject({
    stateId: 'a-doing',
    priority: 0,
    assigneeId: null,
    projectId: null,
    labelIds: ['label-1']
  })
})

it('sends an explicit empty description only after typed text is erased', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  const { result } = renderHook(() =>
    useTaskPageLinearIssueCreation({ ...model, ...useTaskPageLinearCreationState(model) })
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
    // Restoring an empty draft must not count as typing.
    result.current.setNewLinearIssueBody('')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))
  expect(result.current.newLinearIssueBodyTouched).toBe(false)
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).not.toHaveProperty('description')

  act(() => result.current.setNewLinearIssueBody('draft'))
  act(() => result.current.setNewLinearIssueBody(''))
  expect(result.current.newLinearIssueBodyTouched).toBe(true)
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[1]).toHaveProperty('description', '')

  act(() => result.current.setNewLinearIssueBody('   '))
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[2]).not.toHaveProperty('description')
})

it('clears bodyTouched when the form completes or hands off to another runtime', () => {
  const form: LinearIssueForm = {
    occurrence: {},
    titleContributor: {},
    bodyContributor: {},
    title: 'Fix it',
    body: '',
    bodyTouched: true,
    open: true,
    runtime: 'local',
    attempt: null,
    stateId: null,
    stateIdTouched: false,
    assigneeId: undefined,
    priority: null,
    projectId: undefined,
    labelIds: [],
    retirement: null
  }
  expect(linearIssueFormSignature(form).bodyTouched).toBe(true)
  expect(
    completeLinearIssueForm(form, 'local', 'local', linearIssueFormSignature(form))
  ).toMatchObject({ open: false, body: '', bodyTouched: false })
  expect(handoffLinearIssueForm(form, 'remote')).toMatchObject({
    open: false,
    runtime: 'remote',
    body: '',
    bodyTouched: false
  })
})

it('preserves erased-body intent in the retired draft across an open-form runtime handoff', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  const runtimeRef = { current: 'local' }
  const hookModel = (runtime: string) => ({
    ...model,
    providerRuntimeContextKey: runtime,
    providerRuntimeContextKeyRef: runtimeRef
  })
  const { result, rerender } = renderHook(
    ({ runtime }: { runtime: string }) =>
      useTaskPageLinearIssueCreation({
        ...hookModel(runtime),
        ...useTaskPageLinearCreationState(hookModel(runtime))
      }),
    { initialProps: { runtime: 'local' } }
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
    result.current.setNewLinearIssueBody('draft')
    result.current.setNewLinearIssueBody('')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))
  expect(result.current.newLinearIssueBodyTouched).toBe(true)

  runtimeRef.current = 'remote'
  rerender({ runtime: 'remote' })
  // The next field action hands the open form off, resetting the active form.
  act(() => result.current.setNewLinearIssueBody(''))
  expect(result.current.newLinearIssueOpen).toBe(false)
  expect(result.current.newLinearIssueBody).toBe('')
  expect(result.current.newLinearIssueBodyTouched).toBe(false)

  const retired = result.current.captureNewLinearIssueDraft()
  expect(retired.signature).toMatchObject({ title: 'Fix it', body: '', bodyTouched: true })
  expect(retired.draft).toMatchObject({ title: 'Fix it', body: '', bodyTouched: true })

  act(() => {
    result.current.setNewLinearIssueTitle(retired.draft.title)
    result.current.setNewLinearIssueBody(retired.draft.body)
    result.current.syncNewLinearIssueBodyTouched(retired.draft.bodyTouched)
    result.current.setNewLinearIssueOpen(true)
  })
  expect(result.current.newLinearIssueBodyTouched).toBe(true)
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).toHaveProperty('description', '')
})

it('preserves erased-body intent with no title through the stored draft on reopen', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  const runtimeRef = { current: 'local' }
  const hookModel = (runtime: string) => ({
    ...model,
    providerRuntimeContextKey: runtime,
    providerRuntimeContextKeyRef: runtimeRef
  })
  const { result, rerender } = renderHook(
    ({ runtime }: { runtime: string }) =>
      useTaskPageLinearIssueCreation({
        ...hookModel(runtime),
        ...useTaskPageLinearCreationState(hookModel(runtime))
      }),
    { initialProps: { runtime: 'local' } }
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueBody('draft')
    result.current.setNewLinearIssueBody('')
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))
  expect(result.current.newLinearIssueTitle).toBe('')
  expect(result.current.newLinearIssueBodyTouched).toBe(true)

  runtimeRef.current = 'remote'
  rerender({ runtime: 'remote' })
  act(() => result.current.setNewLinearIssueBody(''))
  expect(result.current.newLinearIssueOpen).toBe(false)
  expect(result.current.newLinearIssueBodyTouched).toBe(false)
  expect(useAppStore.getState().newLinearIssueDraft).toEqual({
    title: '',
    body: '',
    bodyTouched: true
  })

  // Mirrors the Filters.tsx reopen restore reading the stored draft.
  const issueDraft = useAppStore.getState().newLinearIssueDraft
  act(() => {
    result.current.setNewLinearIssueTitle(issueDraft?.title ?? '')
    result.current.setNewLinearIssueBody(issueDraft?.body ?? '')
    result.current.syncNewLinearIssueBodyTouched(issueDraft?.bodyTouched ?? false)
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueTitle('Fix it')
  })
  expect(result.current.newLinearIssueBodyTouched).toBe(true)
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).toHaveProperty('description', '')
})

it('clears the stored erased-body draft on completion so a new issue starts untouched', async () => {
  states.set('A', Promise.resolve([todo('a-todo')]))
  const { result } = renderHook(() =>
    useTaskPageLinearIssueCreation({ ...model, ...useTaskPageLinearCreationState(model) })
  )
  act(() => {
    result.current.setNewLinearIssueOpen(true)
    result.current.setNewLinearIssueBody('draft')
    result.current.setNewLinearIssueBody('')
    result.current.setNewLinearIssueOpen(false)
  })
  await waitFor(() => expect(result.current.newLinearIssueStateId).toBe('a-todo'))
  expect(useAppStore.getState().newLinearIssueDraft).toEqual({
    title: '',
    body: '',
    bodyTouched: true
  })

  const reopenFromStoredDraft = () => {
    const issueDraft = useAppStore.getState().newLinearIssueDraft
    act(() => {
      result.current.setNewLinearIssueTitle(issueDraft?.title ?? '')
      result.current.setNewLinearIssueBody(issueDraft?.body ?? '')
      result.current.syncNewLinearIssueBodyTouched(issueDraft?.bodyTouched ?? false)
      result.current.setNewLinearIssueOpen(true)
    })
  }
  reopenFromStoredDraft()
  expect(result.current.newLinearIssueBodyTouched).toBe(true)
  act(() => result.current.setNewLinearIssueTitle('Fix it'))

  const submitted = result.current.captureNewLinearIssueDraft()
  act(() => result.current.completeNewLinearIssueDraft(submitted))
  expect(result.current.newLinearIssueOpen).toBe(false)
  expect(result.current.newLinearIssueBodyTouched).toBe(false)
  expect(useAppStore.getState().newLinearIssueDraft).toBeNull()

  reopenFromStoredDraft()
  expect(result.current.newLinearIssueBodyTouched).toBe(false)
  act(() => result.current.setNewLinearIssueTitle('Fix it again'))
  await act(() => result.current.handleCreateNewLinearIssue())
  expect(sent[0]).not.toHaveProperty('description')
})

function attributesModel(touched: boolean): TaskPageComposerActionsModel {
  const noop = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields IssueAttributes reads are provided.
  return {
    newLinearIssueSubmitting: false,
    newLinearIssueStateId: 'a-todo',
    newLinearIssueStateTouched: touched,
    setNewLinearIssueStateId: noop,
    newLinearIssueAssigneeId: undefined,
    setNewLinearIssueAssigneeId: noop,
    newLinearIssuePriority: null,
    setNewLinearIssuePriority: noop,
    newLinearIssueProjectId: undefined,
    setNewLinearIssueProjectId: noop,
    newLinearIssueLabelIds: [],
    setNewLinearIssueLabelIds: noop,
    newLinearIssueProjects: [],
    newLinearIssueProjectsLoading: false,
    newLinearStates: { data: [todo('a-todo')], loading: false },
    newLinearMembers: { data: [], loading: false },
    newLinearLabels: { data: [], loading: false }
  } as unknown as TaskPageComposerActionsModel
}

it('shows the Status placeholder while the auto-selected status is untouched', () => {
  const untouched = render(<TaskPageLinearIssueAttributes model={attributesModel(false)} />)
  expect(screen.getByText('Status')).toBeTruthy()
  expect(screen.queryByText('Todo')).toBeNull()
  untouched.unmount()

  render(<TaskPageLinearIssueAttributes model={attributesModel(true)} />)
  expect(screen.getByText('Todo')).toBeTruthy()
  expect(screen.queryByText('Status')).toBeNull()
})
