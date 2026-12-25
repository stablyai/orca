// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { getRenderableFolderWorkspaces } from '../../../../shared/sidebar-list/folders/folder-workspace-lanes'
import { makeFolderWorkspace } from './folder-workspace.test-fixture'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

type Answer = { folderWorkspaces: FolderWorkspace[] }
const SERVER = { runtimeEnvironmentId: 'env-remote' }

function makeGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: 'group-1',
    name: 'Group',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  callRuntimeRpcMock.mockReset()
  useAppStore.setState({
    projectGroups: [],
    folderWorkspaces: [],
    folderWorkspaceCatalogByHost: {},
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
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
  await flushMicrotasks()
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

it('loads answering computers without waiting for a silent one, keeping the silent rows and owners', async () => {
  const calls = new Map<string, number>()
  const count = (key: string): void => {
    calls.set(key, (calls.get(key) ?? 0) + 1)
  }
  const localGroups = deferred<ProjectGroup[]>()
  const localFolders = deferred<FolderWorkspace[]>()
  const envAGroups = deferred<{ groups: ProjectGroup[] }>()
  const envAFolders = deferred<Answer>()
  const envBGroups = deferred<{ groups: ProjectGroup[] }>()
  const envBFolders = deferred<Answer>()
  const silentGroups = deferred<{ groups: ProjectGroup[] }>()
  const silentFolders = deferred<Answer>()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the catalog IPC calls used by all-host load.
  window.api = {
    runtimeEnvironments: {
      list: async () => [{ id: 'env-a' }, { id: 'env-b' }, { id: 'env-silent' }]
    },
    projectGroups: {
      list: () => {
        count('local:projectGroup.list')
        return localGroups.promise
      }
    },
    folderWorkspaces: {
      list: () => {
        count('local:folderWorkspace.list')
        return localFolders.promise
      }
    }
  } as unknown as Window['api']

  callRuntimeRpcMock.mockImplementation(
    (target: { kind: string; environmentId?: string }, method: string) => {
      const envId = target.environmentId ?? 'local'
      count(`${envId}:${method}`)
      if (envId === 'env-a') {
        return method === 'projectGroup.list' ? envAGroups.promise : envAFolders.promise
      }
      if (envId === 'env-b') {
        return method === 'projectGroup.list' ? envBGroups.promise : envBFolders.promise
      }
      return method === 'projectGroup.list' ? silentGroups.promise : silentFolders.promise
    }
  )

  useAppStore.setState({
    projectGroups: [
      makeGroup({ id: 'silent-g', name: 'Silent Group', executionHostId: 'runtime:env-silent' })
    ],
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'shared-f',
        projectGroupId: 'silent-g',
        name: 'Silent Folder',
        executionHostId: 'runtime:env-silent'
      }),
      makeFolderWorkspace({
        id: 'silent-no-group',
        projectGroupId: 'shared-g',
        name: 'Silent Waiting Group',
        executionHostId: 'runtime:env-silent'
      })
    ],
    restoredRuntimeHostIdByWorkspaceSessionKey: {
      'folder:silent-unloaded': 'runtime:env-silent',
      'folder:silent-no-group': 'runtime:env-silent',
      'folder:env-a-only': 'runtime:env-a'
    }
  })

  const load = useAppStore.getState().fetchFolderWorkspacesForAllHosts({ withGroups: true })
  await flushMicrotasks()

  // Local still reads groups before folders; paired computers send both at once.
  expect(calls.get('local:projectGroup.list')).toBe(1)
  expect(calls.get('local:folderWorkspace.list')).toBeUndefined()
  expect(calls.get('env-a:projectGroup.list')).toBe(1)
  expect(calls.get('env-a:folderWorkspace.list')).toBe(1)
  expect(calls.get('env-b:projectGroup.list')).toBe(1)
  expect(calls.get('env-b:folderWorkspace.list')).toBe(1)
  expect(calls.get('env-silent:projectGroup.list')).toBe(1)
  expect(calls.get('env-silent:folderWorkspace.list')).toBe(1)

  // env-a's folder reply arrives first and waits for env-a's own group reply.
  envAFolders.resolve({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'shared-f', projectGroupId: 'shared-g', name: 'A Folder' })
    ]
  })
  await flushMicrotasks()
  expect(
    useAppStore.getState().folderWorkspaces.some((w) => w.executionHostId === 'runtime:env-a')
  ).toBe(false)

  // Now local, env-a, and env-b answer while env-silent never answers.
  envAGroups.resolve({ groups: [makeGroup({ id: 'shared-g', name: 'A Group' })] })
  envBGroups.resolve({ groups: [makeGroup({ id: 'shared-g', name: 'B Group' })] })
  envBFolders.resolve({
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'shared-f', projectGroupId: 'shared-g', name: 'B Folder' })
    ]
  })
  localGroups.resolve([makeGroup({ id: 'shared-g', name: 'Local Group' })])
  await flushMicrotasks()
  localFolders.resolve([
    makeFolderWorkspace({ id: 'shared-f', projectGroupId: 'shared-g', name: 'Local Folder' })
  ])
  await flushMicrotasks()

  const stateWhileSilent = useAppStore.getState()
  const renderable = getRenderableFolderWorkspaces(
    stateWhileSilent.folderWorkspaces,
    stateWhileSilent.projectGroups
  ).map((pair) => [
    pair.folderWorkspace.executionHostId,
    pair.folderWorkspace.name,
    pair.projectGroup.name
  ])

  // silent-no-group does not mix with another computer's shared-g; every answering host shows its own row.
  expect(renderable).toEqual([
    ['runtime:env-silent', 'Silent Folder', 'Silent Group'],
    ['runtime:env-a', 'A Folder', 'A Group'],
    ['runtime:env-b', 'B Folder', 'B Group'],
    ['local', 'Local Folder', 'Local Group']
  ])
  expect(stateWhileSilent.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({
    'folder:silent-unloaded': 'runtime:env-silent',
    'folder:silent-no-group': 'runtime:env-silent',
    'folder:env-a-only': 'runtime:env-a'
  })

  // When env-silent finally fails, its rows and owners survive while answered env-a clears.
  silentGroups.reject(new Error('timeout'))
  silentFolders.reject(new Error('timeout'))
  await load

  const finalState = useAppStore.getState()
  expect(finalState.restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({
    'folder:silent-unloaded': 'runtime:env-silent',
    'folder:silent-no-group': 'runtime:env-silent'
  })
  expect(
    finalState.folderWorkspaces.find((w) => w.executionHostId === 'runtime:env-silent')?.name
  ).toBe('Silent Folder')
  expect(Object.fromEntries(calls)).toEqual({
    'local:projectGroup.list': 1,
    'local:folderWorkspace.list': 1,
    'env-a:projectGroup.list': 1,
    'env-a:folderWorkspace.list': 1,
    'env-b:projectGroup.list': 1,
    'env-b:folderWorkspace.list': 1,
    'env-silent:projectGroup.list': 1,
    'env-silent:folderWorkspace.list': 1
  })
})

it('starts a paired computer group and folder pair beside its project list on connect', async () => {
  const repoRead = deferred<never[]>()
  const groupsRead = deferred<{ groups: ProjectGroup[] }>()
  const foldersRead = deferred<Answer>()
  const calls: string[] = []

  const origFetchRepos = useAppStore.getState().fetchRuntimeEnvironmentRepos
  useAppStore.setState({
    fetchRuntimeEnvironmentRepos: async () => {
      calls.push('repos')
      return repoRead.promise
    }
  })

  callRuntimeRpcMock.mockImplementation((_target: unknown, method: string) => {
    calls.push(method)
    return method === 'projectGroup.list' ? groupsRead.promise : foldersRead.promise
  })

  try {
    const refresh = refreshRuntimeSidebar('env-a', { refreshGroups: true })
    await flushMicrotasks()

    expect(calls).toEqual(['projectGroup.list', 'folderWorkspace.list', 'repos'])

    foldersRead.resolve({
      folderWorkspaces: [
        makeFolderWorkspace({ id: 'f-a', projectGroupId: 'g-a', name: 'Fast Folder' })
      ]
    })
    await flushMicrotasks()
    expect(useAppStore.getState().folderWorkspaces).toEqual([])

    groupsRead.resolve({ groups: [makeGroup({ id: 'g-a', name: 'Fast Group' })] })
    await flushMicrotasks()

    // Both group and folder are already live while repo.list is still pending.
    expect(
      getRenderableFolderWorkspaces(
        useAppStore.getState().folderWorkspaces,
        useAppStore.getState().projectGroups
      ).map((pair) => [pair.folderWorkspace.name, pair.projectGroup.name])
    ).toEqual([['Fast Folder', 'Fast Group']])

    repoRead.resolve([])
    await refresh
    expect(calls).toEqual(['projectGroup.list', 'folderWorkspace.list', 'repos'])
  } finally {
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})
