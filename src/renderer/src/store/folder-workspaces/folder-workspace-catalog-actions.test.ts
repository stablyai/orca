// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import { getRenderableFolderWorkspaces } from '#shared/sidebar-list/folders/folder-workspace-lanes'
import type { OpenPerformanceCountInput } from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import { RuntimeRpcCallError } from '../../runtime/rpc/calls/runtime-rpc-result'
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

it('keeps a folder created while paired project groups are still loading', async () => {
  const groupsRead = deferred<{ groups: ProjectGroup[] }>()
  const foldersRead = deferred<Answer>()
  const origFetchRepos = useAppStore.getState().fetchRuntimeEnvironmentRepos
  useAppStore.setState({ fetchRuntimeEnvironmentRepos: async () => [] })
  callRuntimeRpcMock.mockImplementation((_target: unknown, method: string) => {
    if (method === 'projectGroup.list') {
      return groupsRead.promise
    }
    if (method === 'folderWorkspace.create') {
      return Promise.resolve({
        folderWorkspace: makeFolderWorkspace({ id: 'created', projectGroupId: 'g-a', name: 'New' })
      })
    }
    return foldersRead.promise
  })

  try {
    const refresh = refreshRuntimeSidebar('env-a', { refreshGroups: true })
    await flushMicrotasks()

    foldersRead.resolve({
      folderWorkspaces: [makeFolderWorkspace({ id: 'old', projectGroupId: 'g-a', name: 'Old' })]
    })
    await flushMicrotasks()
    expect(useAppStore.getState().folderWorkspaces.map((w) => w.id)).toEqual(['old'])

    await useAppStore
      .getState()
      .createFolderWorkspace(
        { projectGroupId: 'g-a', name: 'New', folderPath: '/tmp/new' },
        { runtimeEnvironmentId: 'env-a' }
      )
    groupsRead.resolve({ groups: [makeGroup({ id: 'g-a', name: 'Group A' })] })
    await refresh

    expect(useAppStore.getState().folderWorkspaces.map((w) => w.id)).toEqual(['created', 'old'])
    expect(
      getRenderableFolderWorkspaces(
        useAppStore.getState().folderWorkspaces,
        useAppStore.getState().projectGroups
      ).map((pair) => [pair.folderWorkspace.id, pair.projectGroup.name])
    ).toEqual([
      ['created', 'Group A'],
      ['old', 'Group A']
    ])
  } finally {
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})

it('keeps restored owners when either list fails and clears them when a newer read lands', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const slowGroups = deferred<{ groups: ProjectGroup[] }>()
  const slowFolders = deferred<Answer>()

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the catalog IPC calls used by all-host load.
  window.api = {
    runtimeEnvironments: {
      list: async () => [{ id: 'env-ok' }, { id: 'env-no-groups' }, { id: 'env-no-folders' }]
    },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] }
  } as unknown as Window['api']

  callRuntimeRpcMock.mockImplementation((target: { environmentId?: string }, method: string) => {
    if (target.environmentId === 'env-ok') {
      return Promise.resolve(
        method === 'projectGroup.list'
          ? { groups: [makeGroup({ id: 'g-ok' })] }
          : { folderWorkspaces: [] }
      )
    }
    if (target.environmentId === 'env-no-groups') {
      return method === 'projectGroup.list'
        ? slowGroups.promise
        : Promise.resolve({ folderWorkspaces: [] })
    }
    return method === 'projectGroup.list'
      ? Promise.resolve({ groups: [makeGroup({ id: 'g-nf' })] })
      : slowFolders.promise
  })

  useAppStore.setState({
    restoredRuntimeHostIdByWorkspaceSessionKey: {
      'folder:gone-ok': 'runtime:env-ok',
      'folder:keep-no-groups': 'runtime:env-no-groups',
      'folder:keep-no-folders': 'runtime:env-no-folders'
    }
  })

  try {
    const load = useAppStore.getState().fetchFolderWorkspacesForAllHosts({ withGroups: true })
    await flushMicrotasks()

    // Connect read replaces env-ok's start fence while slower hosts are still pending.
    await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: 'env-ok' })
    slowGroups.reject(new Error('groups down'))
    slowFolders.reject(new Error('folders down'))
    await load

    expect(useAppStore.getState().restoredRuntimeHostIdByWorkspaceSessionKey).toEqual({
      'folder:keep-no-groups': 'runtime:env-no-groups',
      'folder:keep-no-folders': 'runtime:env-no-folders'
    })
    expect(
      warnSpy.mock.calls.filter(
        ([msg]) =>
          typeof msg === 'string' && msg.includes('project groups') && msg.includes('env-no-groups')
      )
    ).toHaveLength(1)
    expect(errSpy).not.toHaveBeenCalled()
  } finally {
    warnSpy.mockRestore()
    errSpy.mockRestore()
  }
})

it('counts once across start, connect and project events and ignores a replaced read that fails', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const counts: OpenPerformanceCountInput[] = []
  let nowMs = 1_000
  const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
  const origApi = window.api
  const origFetchRepos = useAppStore.getState().fetchRuntimeEnvironmentRepos
  useAppStore.setState({ fetchRuntimeEnvironmentRepos: async () => [] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the catalog IPC calls used by paired loads.
  window.api = {
    runtimeEnvironments: { list: async () => [{ id: 'env-once' }, { id: 'env-replaced' }] },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] },
    telemetryCountOpen: (count: OpenPerformanceCountInput) => counts.push(count)
  } as unknown as Window['api']

  const staleStart = deferred<Answer>()
  const fastRefresh = deferred<Answer>()
  let replacedReads = 0
  callRuntimeRpcMock.mockImplementation((target: { environmentId?: string }, method: string) =>
    method === 'projectGroup.list'
      ? Promise.resolve({ groups: [] })
      : target.environmentId === 'env-replaced'
        ? ++replacedReads === 1
          ? staleStart.promise
          : fastRefresh.promise
        : Promise.resolve({ folderWorkspaces: [] })
  )

  try {
    const start = useAppStore.getState().fetchFolderWorkspacesForAllHosts({ withGroups: true })
    await flushMicrotasks()
    for (let i = 0; i < 6; i += 1) {
      await refreshRuntimeSidebar('env-once', { refreshGroups: true })
    }
    nowMs = 9_000
    const second = refreshRuntimeSidebar('env-replaced', { refreshGroups: true })
    await flushMicrotasks()
    nowMs = 9_050
    fastRefresh.resolve({ folderWorkspaces: [] })
    await second
    staleStart.reject(
      new RuntimeRpcCallError({
        id: '1',
        ok: false,
        error: { code: 'runtime_timeout', message: 'Request timed out' }
      })
    )
    await start
    expect(counts).toEqual([
      { kind: 'host_folders', band: 'lt_1s' },
      { kind: 'host_folders', band: 'lt_10s' }
    ])
  } finally {
    nowSpy.mockRestore()
    warnSpy.mockRestore()
    window.api = origApi
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})

// Losing its host hides a local bot, and sends its folder's rename or delete to the other computer.
it("keeps this app's folders local when only a paired copy of its data lists their group", async () => {
  const origApi = window.api
  const folder = makeFolderWorkspace({ id: 'bot-home', projectGroupId: 'bots' })
  window.api = {
    ...origApi,
    folderWorkspaces: { ...origApi?.folderWorkspaces, list: async () => [folder] }
  }
  // This app hides its own Bots group; the copy, whose folders moved, lists it.
  useAppStore.setState({
    projectGroups: [makeGroup({ id: 'bots', executionHostId: 'runtime:env-remote' })]
  })
  callRuntimeRpcMock.mockResolvedValue({ folderWorkspaces: [folder] })
  try {
    const { fetchFolderWorkspaces } = useAppStore.getState()
    await fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    await fetchFolderWorkspaces(SERVER)
    await fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    expect(
      useAppStore
        .getState()
        .folderWorkspaces.map(({ id, executionHostId }) => [id, executionHostId])
    ).toEqual([
      ['bot-home', 'local'],
      ['bot-home', 'runtime:env-remote']
    ])
    // The sidebar and the Dock number list only the copy's folder under the copy's group.
    const { folderWorkspaces, projectGroups } = useAppStore.getState()
    expect(
      getRenderableFolderWorkspaces(folderWorkspaces, projectGroups).map(
        ({ folderWorkspace }) => folderWorkspace.executionHostId
      )
    ).toEqual(['runtime:env-remote'])
  } finally {
    window.api = origApi
  }
})
