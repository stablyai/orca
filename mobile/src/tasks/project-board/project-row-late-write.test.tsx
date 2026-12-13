import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { resetDurableDraftFieldsForTests } from '../../drafts/durable-draft-fields'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { DetailPayload } from '../mobile-tasks-provider-detail-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import { useMobileTasksProjectWorkspaceCommentActions } from './use-mobile-tasks-project-workspace-comment-actions'
import { useMobileTasksWorkspaceAndProjectState } from './use-mobile-tasks-workspace-and-project-state'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

function projectRow(id: string, number: number): GitHubProjectRow {
  return {
    id,
    itemType: 'ISSUE',
    content: {
      number,
      title: id,
      body: '',
      url: null,
      state: 'OPEN',
      isDraft: null,
      repository: 'acme/app',
      labels: [],
      assignees: []
    },
    updatedAt: ''
  }
}

const rowA = projectRow('A', 1)
const rowB = projectRow('B', 2)
const detailB: DetailPayload = {
  provider: 'github',
  body: 'B body',
  comments: [],
  labels: [],
  assignees: [],
  reviewRequests: [],
  latestReviews: [],
  checks: [],
  files: []
}

type WorkspaceModel = Parameters<typeof useMobileTasksProjectWorkspaceCommentActions>[0]
let root: ReactTestRenderer | null = null
afterEach(() => {
  act(() => root?.unmount())
  resetDurableDraftFieldsForTests()
})

// Sends a comment on A, then opens B before A's reply arrives.
async function sendOnAThenOpenB() {
  const client = createFakeRpcClient()
  let model!: ReturnType<typeof useMobileTasksProjectWorkspaceCommentActions>
  function Screen() {
    const [error, setError] = useState('')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these are the only earlier-stage fields the two hooks read for a comment.
    const route = { actionItem: null, client, error, setError } as unknown as Parameters<
      typeof useMobileTasksWorkspaceAndProjectState
    >[0]
    const state = useMobileTasksWorkspaceAndProjectState(route)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same shape rule, plus the real state above.
    const workspace = state as unknown as WorkspaceModel
    model = useMobileTasksProjectWorkspaceCommentActions(workspace)
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  act(() => model.setProjectRowItem(rowA))
  act(() => model.setProjectCommentDraft('for A'))
  act(() => void model.addProjectRowComment(rowA))
  act(() => {
    model.setProjectRowItem(rowB)
    model.setProjectRowDetail(detailB)
  })
  act(() => model.setProjectCommentDraft('for B'))
  return {
    model: () => model,
    reply: (result: unknown) =>
      act(async () =>
        client.requests[0].resolve({ id: '1', ok: true, result, _meta: { runtimeId: 'r' } })
      )
  }
}

it('keeps a comment posted on a left row out of the open row and its draft', async () => {
  const { model, reply } = await sendOnAThenOpenB()
  await reply({ ok: true, comment: { id: 9, body: 'for A' } })

  expect(model().projectMutating).toBe(false)
  expect(model().projectRowDetail).toEqual(detailB)
  expect(model().projectCommentDraft).toBe('for B')
  act(() => model().setProjectRowItem(rowA))
  expect(model().projectCommentDraft).toBe('')
})

it('reports a failed comment on a left row on the list and keeps its draft', async () => {
  const { model, reply } = await sendOnAThenOpenB()
  await reply({ ok: false, error: { type: 'network', message: 'Network down' } })

  expect(model().projectRowDetailError).toBe('')
  expect(model().error).toBe('#1: Network down')
  act(() => model().setProjectRowItem(rowA))
  expect(model().projectCommentDraft).toBe('for A')
  expect(model().error).toBe('')
})
