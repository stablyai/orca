import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { resetDurableDraftFieldsForTests } from '../../../drafts/durable-draft-fields'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { useMobileTasksSelection } from '../../item-detail/github-task-identity'
import { useMobileTasksItemState } from '../../item-detail/use-mobile-tasks-item-state'
import type { ActionableTaskItem } from '../../mobile-tasks-project-workspace-types'
import type { DetailPayload } from '../../mobile-tasks-provider-detail-types'
import { useMobileTasksWorkspaceAndProjectState } from '../../project-board/use-mobile-tasks-workspace-and-project-state'
import { useMobileTasksLinearItemActions } from './use-mobile-tasks-linear-item-actions'

vi.mock('react-native', () => ({}))
vi.mock('../../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

function linearTask(
  id: string,
  projectId?: string
): Extract<ActionableTaskItem, { provider: 'linear' }> {
  return {
    key: `linear:w:${id}`,
    provider: 'linear',
    title: id,
    subtitle: '',
    status: 'Todo',
    updatedAt: '',
    source: {
      id,
      workspaceId: 'w',
      identifier: id,
      title: id,
      url: '',
      labels: [],
      priority: 0,
      updatedAt: '',
      state: { name: 'Todo', type: 'unstarted', color: '' },
      team: { id: 't', key: 'ENG', name: 'Engineering' },
      ...(projectId ? { project: { id: projectId, name: 'Launch' } } : {})
    }
  }
}

const detailOf = (description: string): DetailPayload => ({
  provider: 'linear',
  description,
  comments: [],
  labels: [],
  children: []
})

type LinearModel = Parameters<typeof useMobileTasksLinearItemActions>[0]
let root: ReactTestRenderer | null = null
afterEach(() => {
  act(() => root?.unmount())
  resetDurableDraftFieldsForTests()
})

function mountLinearActions() {
  const client = createFakeRpcClient()
  let model!: ReturnType<typeof useMobileTasksLinearItemActions>
  function Screen() {
    const [, setError] = useState('')
    const item = useMobileTasksItemState()
    const selection = useMobileTasksSelection(
      client,
      item.readDetailPayload,
      item.reconcilePrFileConnection
    )
    const route = { ...item, ...selection, client, setError, commentSendNotice: null }
    const state = useMobileTasksWorkspaceAndProjectState(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open item is the only earlier-stage field this hook reads for this test.
      route as unknown as Parameters<typeof useMobileTasksWorkspaceAndProjectState>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real state above holds every field the hook picks.
    const actions = useMobileTasksLinearItemActions({
      ...route,
      ...state
    } as unknown as LinearModel)
    model = actions
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  return { client, model: () => model }
}

async function requestSubIssueProjectId(projectId?: string): Promise<unknown> {
  const task = linearTask('A', projectId)
  const { client, model } = mountLinearActions()
  act(() => {
    model().setActionItem(task)
    model().setDetailPayload(detailOf('A'))
    model().setLinearSubIssueTitle('Write docs')
  })
  await act(async () => {
    void model().createLinearSubIssue(task)
  })
  const request = client.requests.find((entry) => entry.method === 'linear.createIssue')
  if (!request) {
    throw new Error('linear.createIssue request was not sent')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test boundary; args are captured from the client call this code makes and only read here.
  const payload = request.args[1] as Record<string, unknown>
  await act(async () => {
    request.resolve({
      id: '1',
      ok: true,
      result: { ok: true, id: 'child', identifier: 'ENG-2', title: 'Write docs', url: '' },
      _meta: { runtimeId: 'r' }
    })
  })
  return payload.projectId
}

it('omits projectId when creating a sub-issue under a parent without a project', async () => {
  const projectId = await requestSubIssueProjectId()
  expect(projectId).toBeUndefined()
})

it('inherits the parent project when creating a sub-issue', async () => {
  const projectId = await requestSubIssueProjectId('project-1')
  expect(projectId).toBe('project-1')
})
