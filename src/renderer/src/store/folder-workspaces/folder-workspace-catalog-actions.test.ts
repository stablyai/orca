// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getRenderableFolderWorkspaces } from '../../../../shared/sidebar-list/folders/folder-workspace-lanes'
import type { OpenPerformanceCountInput } from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../runtime/rpc/calls/runtime-rpc-result'
import { makeFolderWorkspace } from './folder-workspace.test-fixture'

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpcMock(...args)
}))

type Answer = { folderWorkspaces: FolderWorkspace[] }
const SERVER = { runtimeEnvironmentId: 'env-remote' }

function makeRuntimeStatus(runtimeId: string): RuntimeStatus {
  return {
    runtimeId,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
}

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
  const counts: OpenPerformanceCountInput[] = []
  let nowMs = 1_000
  const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
  const origApi = window.api
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only telemetryCountOpen for this test.
  window.api = { telemetryCountOpen: (count) => counts.push(count) } as unknown as Window['api']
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

    nowMs = 1_050
    foldersRead.resolve({
      folderWorkspaces: [makeFolderWorkspace({ id: 'old', projectGroupId: 'g-a', name: 'Old' })]
    })
    await flushMicrotasks()
    expect(useAppStore.getState().folderWorkspaces.map((w) => w.id)).toEqual(['old'])
    expect(counts).toEqual([])

    await useAppStore
      .getState()
      .createFolderWorkspace(
        { projectGroupId: 'g-a', name: 'New', folderPath: '/tmp/new' },
        { runtimeEnvironmentId: 'env-a' }
      )
    nowMs = 2_500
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
    expect(counts).toEqual([{ kind: 'host_folders', band: 'lt_3s' }])
  } finally {
    nowSpy.mockRestore()
    window.api = origApi
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})

it('keeps restored owners when either list fails and clears them when a newer read lands', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const slowGroups = deferred<{ groups: ProjectGroup[] }>()
  const slowFolders = deferred<Answer>()
  const counts: OpenPerformanceCountInput[] = []

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the catalog IPC calls used by all-host load.
  window.api = {
    runtimeEnvironments: {
      list: async () => [{ id: 'env-ok' }, { id: 'env-no-groups' }, { id: 'env-no-folders' }]
    },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] },
    telemetryCountOpen: (count) => counts.push(count)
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
    expect(counts).toEqual([
      { kind: 'host_folders', band: 'lt_1s' },
      { kind: 'host_folders_failed', reason: 'unreachable' },
      { kind: 'host_folders_failed', reason: 'unreachable' }
    ])
  } finally {
    warnSpy.mockRestore()
    errSpy.mockRestore()
  }
})

it('classifies paired folder load failures and ignores removed or canceled hosts', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const counts: OpenPerformanceCountInput[] = []
  const pendingRemoved = deferred<Answer>()
  const rpcError = (code: string, message: string): RuntimeRpcCallError =>
    new RuntimeRpcCallError({ id: '1', ok: false, error: { code, message } })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the catalog IPC calls used by all-host load.
  window.api = {
    runtimeEnvironments: {
      list: async () => [
        { id: 'env-timeout' },
        { id: 'env-refused' },
        { id: 'env-down' },
        { id: 'env-aborted' },
        { id: 'env-removed' }
      ]
    },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] },
    telemetryCountOpen: (count) => counts.push(count)
  } as unknown as Window['api']

  callRuntimeRpcMock.mockImplementation((target: { environmentId?: string }, method: string) => {
    if (target.environmentId === 'env-removed') {
      return method === 'projectGroup.list'
        ? Promise.resolve({ groups: [] })
        : pendingRemoved.promise
    }
    if (target.environmentId === 'env-timeout') {
      return Promise.reject(rpcError('runtime_timeout', 'Request timed out'))
    }
    if (target.environmentId === 'env-refused') {
      return Promise.reject(rpcError('unauthorized', 'Pairing revoked'))
    }
    if (target.environmentId === 'env-down') {
      return Promise.reject(rpcError('remote_runtime_unavailable', 'Could not connect'))
    }
    return Promise.reject(new RuntimeConnectionChangedBeforeSendError('changed'))
  })

  try {
    const load = useAppStore.getState().fetchFolderWorkspacesForAllHosts({ withGroups: true })
    await flushMicrotasks()
    useAppStore.setState({ removedRuntimeEnvironmentIds: new Set(['env-removed']) })
    pendingRemoved.reject(rpcError('remote_runtime_unavailable', 'Could not connect'))
    await load

    expect(counts).toEqual([
      { kind: 'host_folders_failed', reason: 'timed_out' },
      { kind: 'host_folders_failed', reason: 'refused' },
      { kind: 'host_folders_failed', reason: 'unreachable' }
    ])
  } finally {
    warnSpy.mockRestore()
  }
})

it('counts once per contact across start, connect and project events, and recounts after re-contact', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const counts: OpenPerformanceCountInput[] = []
  const origApi = window.api
  const origFetchRepos = useAppStore.getState().fetchRuntimeEnvironmentRepos
  useAppStore.setState({ fetchRuntimeEnvironmentRepos: async () => [] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the catalog IPC calls used by paired loads.
  window.api = {
    runtimeEnvironments: { list: async () => [{ id: 'env-contact' }] },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] },
    telemetryCountOpen: (count) => counts.push(count)
  } as unknown as Window['api']

  const okAnswer = (_target: unknown, method: string): Promise<unknown> =>
    Promise.resolve(method === 'projectGroup.list' ? { groups: [] } : { folderWorkspaces: [] })
  callRuntimeRpcMock.mockImplementation(okAnswer)

  const runtimeStatus = makeRuntimeStatus('rt-1')

  try {
    await useAppStore.getState().fetchFolderWorkspacesForAllHosts({ withGroups: true })
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus(
        'env-contact',
        { status: runtimeStatus, checkedAt: 1 },
        { suppressDisconnectToast: true }
      )
    await refreshRuntimeSidebar('env-contact', { refreshGroups: true })
    expect(counts).toEqual([{ kind: 'host_folders', band: 'lt_1s' }])

    for (let i = 0; i < 5; i += 1) {
      await refreshRuntimeSidebar('env-contact', { refreshGroups: true })
    }
    callRuntimeRpcMock.mockRejectedValueOnce(new Error('transient refresh error'))
    await refreshRuntimeSidebar('env-contact', { refreshGroups: true })
    expect(counts).toEqual([{ kind: 'host_folders', band: 'lt_1s' }])

    // Disconnect and regain contact on the same runtime: hostContactEpoch advances.
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus(
        'env-contact',
        { status: null, checkedAt: 2 },
        { suppressDisconnectToast: true }
      )
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus(
        'env-contact',
        { status: runtimeStatus, checkedAt: 3 },
        { suppressDisconnectToast: true }
      )
    callRuntimeRpcMock.mockImplementation(okAnswer)
    await refreshRuntimeSidebar('env-contact', { refreshGroups: true })
    expect(counts).toEqual([
      { kind: 'host_folders', band: 'lt_1s' },
      { kind: 'host_folders', band: 'lt_1s' }
    ])
  } finally {
    warnSpy.mockRestore()
    errSpy.mockRestore()
    window.api = origApi
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})

it('ignores failures of replaced reads and counts a failure at most once per contact', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const counts: OpenPerformanceCountInput[] = []
  const origApi = window.api
  const origFetchRepos = useAppStore.getState().fetchRuntimeEnvironmentRepos
  useAppStore.setState({ fetchRuntimeEnvironmentRepos: async () => [] })
  const timeoutError = new RuntimeRpcCallError({
    id: '1',
    ok: false,
    error: { code: 'runtime_timeout', message: 'Request timed out' }
  })

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs only the catalog IPC calls used by paired loads.
  window.api = {
    runtimeEnvironments: {
      list: async () => [{ id: 'env-replaced-late' }, { id: 'env-replaced-early' }]
    },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] },
    telemetryCountOpen: (count) => counts.push(count)
  } as unknown as Window['api']

  const staleLate = deferred<Answer>()
  const staleEarly = deferred<Answer>()
  const freshEarly = deferred<Answer>()
  let lateCall = 0
  let earlyCall = 0
  callRuntimeRpcMock.mockImplementation((target: { environmentId?: string }, method: string) => {
    if (method === 'projectGroup.list') {
      return Promise.resolve({ groups: [] })
    }
    if (target.environmentId === 'env-replaced-late') {
      lateCall += 1
      return lateCall === 1 ? staleLate.promise : Promise.resolve({ folderWorkspaces: [] })
    }
    earlyCall += 1
    return earlyCall === 1 ? staleEarly.promise : freshEarly.promise
  })

  try {
    const startLoad = useAppStore.getState().fetchFolderWorkspacesForAllHosts({ withGroups: true })
    await flushMicrotasks()

    // Case 1: newer refresh lands first, then replaced start read times out.
    await refreshRuntimeSidebar('env-replaced-late', { refreshGroups: true })
    staleLate.reject(timeoutError)

    // Case 2: replaced start read times out while newer refresh is still pending, then newer lands.
    const earlyRefresh = refreshRuntimeSidebar('env-replaced-early', { refreshGroups: true })
    await flushMicrotasks()
    staleEarly.reject(timeoutError)
    await flushMicrotasks()
    freshEarly.resolve({ folderWorkspaces: [] })
    await Promise.all([startLoad, earlyRefresh])

    expect(counts).toEqual([
      { kind: 'host_folders', band: 'lt_1s' },
      { kind: 'host_folders', band: 'lt_1s' }
    ])

    // Case 3: repeated failures on the same contact count once until re-contact.
    counts.length = 0
    callRuntimeRpcMock.mockRejectedValue(new Error('offline'))
    await refreshRuntimeSidebar('env-fail-once', { refreshGroups: true })
    await refreshRuntimeSidebar('env-fail-once', { refreshGroups: true })
    expect(counts).toEqual([{ kind: 'host_folders_failed', reason: 'unreachable' }])

    const runtimeStatus = makeRuntimeStatus('rt-2')
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus(
        'env-fail-once',
        { status: null, checkedAt: 1 },
        { suppressDisconnectToast: true }
      )
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus(
        'env-fail-once',
        { status: runtimeStatus, checkedAt: 2 },
        { suppressDisconnectToast: true }
      )
    callRuntimeRpcMock.mockImplementation((_t: unknown, method: string) =>
      Promise.resolve(method === 'projectGroup.list' ? { groups: [] } : { folderWorkspaces: [] })
    )
    await refreshRuntimeSidebar('env-fail-once', { refreshGroups: true })
    expect(counts).toEqual([
      { kind: 'host_folders_failed', reason: 'unreachable' },
      { kind: 'host_folders', band: 'lt_1s' }
    ])
  } finally {
    warnSpy.mockRestore()
    errSpy.mockRestore()
    window.api = origApi
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})

it('drops timings and failures that span system sleep or a stale clock jump', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const counts: OpenPerformanceCountInput[] = []
  let nowMs = 1_000
  const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
  const resumeCallbacks: (() => void)[] = []
  const origApi = window.api
  const origFetchRepos = useAppStore.getState().fetchRuntimeEnvironmentRepos
  useAppStore.setState({ fetchRuntimeEnvironmentRepos: async () => [] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs telemetry and system resume hooks for this test.
  window.api = {
    telemetryCountOpen: (count) => counts.push(count),
    ui: {
      onSystemResumed: (cb: () => void) => {
        resumeCallbacks.push(cb)
        return () => {}
      }
    }
  } as unknown as Window['api']

  try {
    const clockJumpRead = deferred<Answer>()
    callRuntimeRpcMock.mockImplementation((_t: unknown, method: string) =>
      method === 'projectGroup.list' ? Promise.resolve({ groups: [] }) : clockJumpRead.promise
    )
    const jumped = refreshRuntimeSidebar('env-clock-jump', { refreshGroups: true })
    await flushMicrotasks()
    nowMs += 3_600_000
    clockJumpRead.resolve({ folderWorkspaces: [] })
    await jumped

    const resumedRead = deferred<Answer>()
    callRuntimeRpcMock.mockImplementation((_t: unknown, method: string) =>
      method === 'projectGroup.list' ? Promise.resolve({ groups: [] }) : resumedRead.promise
    )
    const resumed = refreshRuntimeSidebar('env-system-resume', { refreshGroups: true })
    await flushMicrotasks()
    nowMs += 500
    resumeCallbacks.forEach((cb) => cb())
    resumedRead.resolve({ folderWorkspaces: [] })
    await resumed

    const resumedFailure = deferred<Answer>()
    callRuntimeRpcMock.mockImplementation((_t: unknown, method: string) =>
      method === 'projectGroup.list' ? Promise.resolve({ groups: [] }) : resumedFailure.promise
    )
    const failed = refreshRuntimeSidebar('env-resume-fail', { refreshGroups: true })
    await flushMicrotasks()
    resumeCallbacks.forEach((cb) => cb())
    resumedFailure.reject(new Error('offline after sleep'))
    await failed

    expect(counts).toEqual([])
  } finally {
    nowSpy.mockRestore()
    warnSpy.mockRestore()
    errSpy.mockRestore()
    window.api = origApi
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})
