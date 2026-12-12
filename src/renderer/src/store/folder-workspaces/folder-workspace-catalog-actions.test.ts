// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { makeFolderWorkspace } from './folder-workspace.test-fixture'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

type Answer = { folderWorkspaces: FolderWorkspace[] }
const SERVER = { runtimeEnvironmentId: 'env-remote' }

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  useAppStore.setState({
    projectGroups: [],
    folderWorkspaces: [],
    folderWorkspaceCatalogByHost: {},
    removedRuntimeEnvironmentIds: new Set()
  })
})

function holdAnswers(): ((rows: Answer) => void)[] {
  const answers: ((rows: Answer) => void)[] = []
  callRuntimeRpcMock.mockImplementation(
    () => new Promise<Answer>((resolve) => answers.push(resolve))
  )
  return answers
}

it('settles a fenced-out read at once when newer rows landed before it answered', async () => {
  const answers = holdAnswers()
  const store = useAppStore.getState()
  const strict = { ...SERVER, throwOnError: true }

  const first = store.fetchFolderWorkspaces(strict)
  const second = store.fetchFolderWorkspaces(strict)
  const third = store.fetchFolderWorkspaces(strict)
  answers[2]({ folderWorkspaces: [makeFolderWorkspace({ id: 'bot-home' })] })
  await third
  answers[0]({ folderWorkspaces: [] })

  await expect(first).resolves.toBeUndefined()
  expect(useAppStore.getState().folderWorkspaces.map((workspace) => workspace.id)).toEqual([
    'bot-home'
  ])
  answers[1]({ folderWorkspaces: [] })
  await second
})

it('settles a read that a newer read fenced out only once the newer rows are in the store', async () => {
  const answers = holdAnswers()
  const store = useAppStore.getState()
  const shownIds = (): string[] =>
    useAppStore.getState().folderWorkspaces.map((workspace) => workspace.id)

  let settled = false
  const opening = store.fetchFolderWorkspaces(SERVER).then(() => {
    settled = true
    return shownIds()
  })
  // The server's own change notice re-reads the same list while the first read is out.
  const refreshing = store.fetchFolderWorkspaces(SERVER)
  answers[0]({ folderWorkspaces: [makeFolderWorkspace({ id: 'older' })] })
  for (let turn = 0; turn < 50; turn += 1) {
    await Promise.resolve()
  }
  expect(settled).toBe(false)
  expect(shownIds()).toEqual([])

  answers[1]({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'older' }),
      makeFolderWorkspace({ id: 'bot-home' })
    ]
  })
  expect(await opening).toEqual(['older', 'bot-home'])
  await refreshing
})

it('reports a superseded read whose replacement failed, but not for a host that went away', async () => {
  const replies: { resolve: (rows: Answer) => void; reject: (error: Error) => void }[] = []
  callRuntimeRpcMock.mockImplementation(
    () => new Promise<Answer>((resolve, reject) => replies.push({ resolve, reject }))
  )
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const store = useAppStore.getState()
  const strict = { ...SERVER, throwOnError: true }

  const failed = store.fetchFolderWorkspaces(strict)
  const replacement = store.fetchFolderWorkspaces(strict)
  replies[1].reject(new Error('offline'))
  await expect(replacement).rejects.toThrow('offline')
  replies[0].resolve({ folderWorkspaces: [] })
  await expect(failed).rejects.toThrow('did not land')

  const gone = store.fetchFolderWorkspaces(strict)
  const later = store.fetchFolderWorkspaces(strict)
  store.markEnvironmentSshStateStale(SERVER.runtimeEnvironmentId)
  replies[3].resolve({ folderWorkspaces: [] })
  replies[2].resolve({ folderWorkspaces: [] })
  await expect(Promise.all([gone, later])).resolves.toEqual([undefined, undefined])
  vi.restoreAllMocks()
})
