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

function linearTask(id: string): Extract<ActionableTaskItem, { provider: 'linear' }> {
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
      team: { id: 't', key: 'ENG', name: 'Engineering' }
    }
  }
}

const taskA = linearTask('A')
const taskB = linearTask('B')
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

function sendOnAThenOpenB() {
  const client = createFakeRpcClient()
  let model!: ReturnType<typeof useMobileTasksLinearItemActions> & {
    error: string
    detailRefreshSeq: number
  }
  function Screen() {
    const [error, setError] = useState('')
    const item = useMobileTasksItemState()
    const selection = useMobileTasksSelection(
      client,
      item.readDetailPayload,
      item.reconcilePrFileConnection
    )
    const route = { ...item, ...selection, client, setError, commentSendNotice: null }
    const state = useMobileTasksWorkspaceAndProjectState(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the open item is the only earlier-stage field this hook reads for a Linear comment.
      route as unknown as Parameters<typeof useMobileTasksWorkspaceAndProjectState>[0]
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real state above holds every field the hook picks.
    const actions = useMobileTasksLinearItemActions({
      ...route,
      ...state
    } as unknown as LinearModel)
    model = { ...actions, error, detailRefreshSeq: item.detailRefreshSeq }
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  act(() => model.setActionItem(taskA))
  act(() => model.setDetailPayload(detailOf('A')))
  act(() => model.setLinearCommentDraft('for A'))
  act(() => void model.addLinearComment(taskA))
  act(() => model.setActionItem(null))
  act(() => model.setActionItem(taskB))
  act(() => model.setDetailPayload(detailOf('B')))
  return {
    model: () => model,
    reply: (result: unknown) =>
      act(async () =>
        client.requests[0].resolve({ id: '1', ok: true, result, _meta: { runtimeId: 'r' } })
      )
  }
}

it('keeps a comment posted on a left issue out of the open issue', async () => {
  const { model, reply } = sendOnAThenOpenB()
  await reply({ ok: true, id: 'c1' })

  expect(model().detailPayload).toEqual(detailOf('B'))
  expect(model().detailRefreshSeq).toBe(0)
  act(() => model().setActionItem(taskA))
  expect(model().linearCommentDraft).toBe('')
})

it('reloads the issue thread when a comment lands after the issue is reopened', async () => {
  const { model, reply } = sendOnAThenOpenB()
  act(() => model().setActionItem(taskA))
  act(() => model().setDetailPayload(detailOf('A')))
  await reply({ ok: true, id: 'c1' })

  expect(model().detailRefreshSeq).toBe(1)
})

it('shows a failed comment only on the issue it was sent from', async () => {
  const { model, reply } = sendOnAThenOpenB()
  await reply({ ok: false, error: 'Network down' })

  expect(model().error).toBe('')
  expect(model().commentSendNotice).toBeNull()
  act(() => model().setActionItem(taskA))
  expect(model().linearCommentDraft).toBe('for A')
  expect(model().commentSendNotice?.slot).toBe('comment')
})
