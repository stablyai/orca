import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { ActionableTaskItem } from '../mobile-tasks-project-workspace-types'
import { useMobileTasksMutation } from '../project-board/use-mobile-tasks-workspace-and-project-state'
import { useMobileTasksSelection } from './github-task-identity'
import { useMobileTasksGitlabGithubStatusActions } from './use-mobile-tasks-gitlab-github-status-actions'

vi.mock('react-native', () => ({}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

function gitlabTask(number: number): Extract<ActionableTaskItem, { provider: 'gitlab' }> {
  return {
    key: `gitlab:${number}`,
    provider: 'gitlab',
    title: '',
    subtitle: '',
    status: 'opened',
    updatedAt: '',
    source: {
      id: String(number),
      type: 'issue',
      number,
      title: '',
      state: 'opened',
      url: '',
      labels: [],
      updatedAt: '',
      author: null,
      repoId: 'r',
      repoName: 'app'
    }
  }
}

const readDetails = () => null
const noop = () => {}
const refreshList = vi.fn()
const captureTaskListRefresh = () => refreshList
let root: ReactTestRenderer | null = null
afterEach(() => {
  act(() => root?.unmount())
  refreshList.mockClear()
})

// Closes item 1, then opens item 2 before the reply arrives.
function closeFirstThenOpenSecond() {
  const client = createFakeRpcClient()
  let model!: ReturnType<typeof useScreen>
  function useScreen() {
    const [error, setError] = useState('')
    const mutation = useMobileTasksMutation()
    const selection = useMobileTasksSelection(client, readDetails, noop)
    const actions = useMobileTasksGitlabGithubStatusActions({
      ...mutation,
      ...selection,
      client,
      setError,
      captureTaskListRefresh,
      detailPayload: null,
      setDetailPayload: noop,
      setItemAddAssigneesDraft: noop,
      setItemAddLabelsDraft: noop,
      setItemRemoveAssigneesDraft: noop,
      setItemRemoveLabelsDraft: noop,
      setItems: noop
    })
    return { ...actions, ...mutation, ...selection, error }
  }
  function Screen() {
    model = useScreen()
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  act(() => model.setActionItem(gitlabTask(1)))
  act(() => void model.toggleGitLabStatus(gitlabTask(1)))
  act(() => model.setActionItem(null))
  act(() => model.setActionItem(gitlabTask(2)))
  return {
    model: () => model,
    reply: (result: unknown) =>
      act(async () =>
        client.requests[0].resolve({ id: '1', ok: true, result, _meta: { runtimeId: 'r' } })
      )
  }
}

it('keeps the open item when closing a left item succeeds', async () => {
  const { model, reply } = closeFirstThenOpenSecond()
  await reply({ ok: true })

  expect(model().actionItem?.key).toBe('gitlab:2')
  expect(model().mutatingStatus).toBe(false)
  expect(refreshList).toHaveBeenCalledOnce()
})

it('keeps the error of a left item off the open item', async () => {
  const { model, reply } = closeFirstThenOpenSecond()
  await reply({ ok: false, error: 'Network down' })

  expect(model().actionItem?.key).toBe('gitlab:2')
  expect(model().error).toBe('')
  expect(model().mutatingStatus).toBe(false)
})
