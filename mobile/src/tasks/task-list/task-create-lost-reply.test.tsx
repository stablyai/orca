import { useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mountFixture } from '../../test-support/rpc-recording/react-mounting/recorder-fixture-shape'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { useMobileTasksTaskCreateActions } from './use-mobile-tasks-task-create-actions'

vi.mock('react-native', () => ({
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../platform/haptics/haptics', () => ({ triggerError: () => {} }))

type CreateModel = Parameters<typeof useMobileTasksTaskCreateActions>[0]

let root: ReactTestRenderer | null = null
afterEach(() => act(() => root?.unmount()))

function openCreateSheet(createSource: CreateModel['createSource']) {
  const client = createFakeRpcClient()
  let model!: ReturnType<typeof useMobileTasksTaskCreateActions>
  function Screen() {
    const [error, setError] = useState('')
    const [createTitle, setCreateTitle] = useState('Totals off by one')
    const [createBody, setCreateBody] = useState('seen on the train')
    const [creatingTask, setCreatingTask] = useState(false)
    const [showCreateTask, setShowCreateTask] = useState(true)
    model = useMobileTasksTaskCreateActions({
      ...mountFixture<CreateModel>({
        hostedRepos: [{ id: 'repo-1' }],
        linearTeams: [{ id: 'team-1', key: 'ENG', name: 'Engineering' }],
        taskStateHydrated: true,
        taskUiReady: true,
        tasksSupported: true
      }),
      client,
      clientRef: { current: client },
      createBody,
      createSource,
      createTitle,
      creatingTask,
      error,
      invalidateTaskStreams: () => {},
      loadTasks: async () => setError(''),
      setActionItem: () => {},
      setCreateBody,
      setCreateTitle,
      setCreatingTask,
      setError,
      setShowCreateTask,
      showCreateTask
    })
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  const settle = async (answer: (sent: (typeof client.requests)[number]) => void) => {
    act(() => void model.createTask())
    await act(async () => answer(client.requests.at(-1)!))
  }
  return { model: () => model, settle }
}

it.each(['github', 'gitlab', 'linear'] as const)(
  'says a %s issue may exist after a lost reply instead of calling the create failed',
  async (source) => {
    const { model, settle } = openCreateSheet(source)

    await settle((sent) => sent.reject(markRpcDeliveryUnknown(new Error('Connection interrupted'))))
    await act(() => model().loadTasks())
    expect(model().createNotice).toBe(
      'This issue may have been created. Check the issues before creating another.'
    )
    expect(model().creatingTask).toBe(false)
    expect(model().createTitle).toBe('Totals off by one')

    await settle((sent) => sent.resolve(rpcSuccess('1', { ok: false, error: 'No write access' })))
    expect(model().createNotice).toBe('No write access')
    expect(model().showCreateTask).toBe(true)

    await settle((sent) =>
      sent.resolve(rpcSuccess('2', { ok: true, number: 28, id: 'i', identifier: 'ENG-28' }))
    )
    expect(model().createNotice).toBe('')
    expect(model().showCreateTask).toBe(false)
  }
)
