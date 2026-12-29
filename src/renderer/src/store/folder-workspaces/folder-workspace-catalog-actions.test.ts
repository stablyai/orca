// @vitest-environment happy-dom

import { beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isCurrentStatusTarget } from '@/components/sidebar/workspace-status/save-workspace-status-changes'
import {
  draggedWorktreeCopiesOf,
  expandDraggedCopies
} from '@/components/sidebar/worktree-list/drag/dragged-worktree-copies'
import {
  finishRemoval,
  prepareRemoval,
  removalScope,
  saveRemoval
} from '@/components/sidebar/workspace-board/surface/workspace-status-removal'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { advanceRuntimeEnvironmentConnectionGeneration } from '../slices/runtime-status/runtime-status-connection-generation'
import { refreshRuntimeSidebar } from '@/hooks/ipc-events/workspace-catalog/runtime-sidebar-refresh'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../shared/project/groups/project-group-types'
import { getRenderableFolderWorkspaces } from '../../../../shared/sidebar-list/folders/folder-workspace-lanes'
import type { OpenPerformanceCountInput } from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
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

const todo = { id: 'todo', label: 'Todo' }
const local = makeFolderWorkspace({ id: 'same', executionHostId: 'local', workspaceStatus: 'todo' })
const ssh = makeFolderWorkspace({
  id: 'same',
  projectGroupId: 'ssh-group',
  connectionId: 'box',
  executionHostId: 'ssh:box',
  workspaceStatus: 'qa'
})

async function removeQa(folder: FolderWorkspace, target: string) {
  const removal = await prepareRemoval(removalScope(), 'qa', 1, target, [
    getFolderWorkspaceWorktree(folder)
  ])
  if (!removal) {
    throw new Error('Unexpected incompatible host')
  }
  saveRemoval(removal)
  return removal
}

it('does not retarget a pending status edit when a paired folder is replaced', () => {
  const group = makeGroup({ executionHostId: 'runtime:env-remote', connectionId: 'box' })
  const folder = makeFolderWorkspace({
    executionHostId: 'runtime:env-remote',
    createdAt: 100,
    connectionId: 'box'
  })
  const [pair] = getRenderableFolderWorkspaces([folder], [group])
  const opened = getFolderWorkspaceWorktree(pair.folderWorkspace)
  const { getKnownWorktreeById } = useAppStore.getState()
  const git = { ...opened, id: 'repo::/path', repoId: 'repo', pairedFolderHostId: undefined }
  const [, dragged] = expandDraggedCopies(
    [{ worktree: git, depth: 0 }],
    draggedWorktreeCopiesOf(git, [git, opened], true)
  )
  useAppStore.setState({
    projectGroups: [makeGroup(), group],
    folderWorkspaces: [{ ...folder, name: 'New' }]
  })
  expect(isCurrentStatusTarget(dragged, getKnownWorktreeById)).toBe(true)
  const unconfirmed = getFolderWorkspaceWorktree({ ...folder, connectionResolved: false })
  expect(isCurrentStatusTarget(unconfirmed, getKnownWorktreeById)).toBe(false)
  useAppStore.setState({ folderWorkspaces: [{ ...folder, connectionResolved: false }] })
  expect(isCurrentStatusTarget(opened, getKnownWorktreeById)).toBe(false)
  expect(isCurrentStatusTarget(unconfirmed, getKnownWorktreeById)).toBe(false)
  useAppStore.setState({
    folderWorkspaces: [{ ...folder, connectionId: null, connectionResolved: true }]
  })
  expect(isCurrentStatusTarget(dragged, getKnownWorktreeById)).toBe(false)
  useAppStore.setState({
    projectGroups: [group],
    folderWorkspaces: [{ ...folder, createdAt: 200 }]
  })
  expect(isCurrentStatusTarget(dragged, getKnownWorktreeById)).toBe(false)
})

it.each([true, false])(
  'keeps revisions on the original inherited host (changes group = %s)',
  async (changeGroup) => {
    const host = 'runtime:env-remote'
    const home = makeGroup({ connectionId: null })
    const away = makeGroup({ id: changeGroup ? 'other' : home.id, connectionId: 'box' })
    const { fetchFolderWorkspaces, getKnownWorktreeById } = useAppStore.getState()
    const current = () => getKnownWorktreeById('folder:same', host)
    const load = async (group: ProjectGroup, revision: number) => {
      const row = makeFolderWorkspace({
        id: 'same',
        projectGroupId: group.id,
        connectionId: group.connectionId,
        connectionResolved: true,
        workspaceStatus: revision ? 'completed' : 'qa',
        workspaceStatusRevision: revision
      })
      const groups = deferred<{ groups: ProjectGroup[] }>()
      callRuntimeRpcMock.mockImplementation((_target, method) =>
        method === 'projectGroup.list' ? groups.promise : { folderWorkspaces: [row] }
      )
      const pending = fetchFolderWorkspaces({
        ...SERVER,
        withGroups: true,
        requireAuthoritative: true
      })
      await flushMicrotasks()
      groups.resolve({ groups: changeGroup ? [home, away] : [group] })
      await pending
    }
    for (const [source, replacement, at] of [
      [home, away, 'ssh:box'],
      [away, home, 'local']
    ] as const) {
      await load(source, 1)
      await load(source, 0)
      expect(current()).toMatchObject({ workspaceStatus: 'completed', workspaceStatusRevision: 1 })
      await load(replacement, 0)
      expect(current()).toMatchObject({
        pairedFolderHostId: at,
        workspaceStatus: 'qa',
        workspaceStatusRevision: 0
      })
    }
  }
)

it.each([null, 'box'])(
  'keeps a refused move on its original host during a group change (connection = %s)',
  async (connectionId) => {
    const api = window.api
    const before = useAppStore.getState()
    const host = 'runtime:env-remote'
    const original = makeGroup({ connectionId })
    const other = makeGroup({ connectionId: connectionId ? null : 'box' })
    const source = makeFolderWorkspace({
      workspaceStatus: 'qa',
      connectionId,
      connectionResolved: true
    })
    const replacement = {
      ...source,
      name: 'Other',
      connectionId: null,
      connectionResolved: undefined,
      workspaceStatus: 'todo',
      workspaceStatusRevision: 1
    }
    const columns = [todo, { id: 'completed', label: 'Completed' }]
    const current = () => before.getKnownWorktreeById('folder:folder-1', host)
    const refresh = () =>
      before.fetchFolderWorkspaces({ ...SERVER, withGroups: true, requireAuthoritative: true })
    replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1 }])
    useAppStore.setState({ workspaceStatuses: columns, committedWorkspaceStatuses: columns })
    Object.assign(window, {
      api: {
        runtimeEnvironments: { call: async () => createCompatibleRuntimeStatusResponse() },
        ui: { readHostWorkspaceStatuses: async () => columns }
      }
    })
    const held = deferred<Answer>()
    let group = original
    let listing: Answer | Promise<Answer> = { folderWorkspaces: [source] }
    let stored = source
    callRuntimeRpcMock.mockImplementation((_target, method, params) => {
      if (method === 'projectGroup.list') {
        return { groups: [group] }
      }
      if (method === 'folderWorkspace.list') {
        return listing
      }
      if (group !== original) {
        return { folderWorkspace: null }
      }
      stored = { ...source, workspaceStatus: params.relocateStatus.to, workspaceStatusRevision: 1 }
      return { folderWorkspace: stored }
    })
    try {
      await refresh()
      const removal = await removeQa(useAppStore.getState().folderWorkspaces[0], 'completed')
      try {
        group = other
        listing = { folderWorkspaces: [replacement] }
        expect(await finishRemoval(removal, before.updateWorktreeMeta, false)).toBe('retry')
        expect(current()?.workspaceStatus).toBe('qa')
        listing = held.promise
        const pending = refresh()
        await flushMicrotasks()
        const at = connectionId ? 'ssh:box' : 'local'
        expect(current()?.pairedFolderHostId).toBe(at)
        const state = useAppStore.getState()
        expect(state.projectGroups[0].connectionId).toBe(other.connectionId)
        const [pair] = getRenderableFolderWorkspaces(state.folderWorkspaces, state.projectGroups)
        expect(getFolderWorkspaceWorktree(pair.folderWorkspace).pairedFolderHostId).toBe(at)
        held.resolve({ folderWorkspaces: [replacement] })
        await pending
        group = original
        expect(await finishRemoval(removal, before.updateWorktreeMeta, true)).toBe('retry')
        expect(localStorage.getItem(removal.key)).not.toBeNull()
        const opened = getFolderWorkspaceWorktree(useAppStore.getState().folderWorkspaces[0])
        listing = { folderWorkspaces: [source] }
        expect(await finishRemoval(removal, before.updateWorktreeMeta, true)).toBe('done')
        expect(isCurrentStatusTarget(opened, before.getKnownWorktreeById)).toBe(false)
        expect(stored.workspaceStatus).toBe('completed')
        expect(localStorage.getItem(removal.key)).toBeNull()
      } finally {
        localStorage.removeItem(removal.key)
      }
    } finally {
      replaceRuntimeEnvironmentRevisions([])
      window.api = api
      useAppStore.setState(before, true)
    }
  }
)

it('refuses hostless status edits on twins even with an active SSH selection', async () => {
  const before = useAppStore.getState()
  const api = window.api
  const rows = [local, ssh]
  const worktreeId = 'folder:same'
  const updates = { workspaceStatus: 'completed' }
  useAppStore.setState({
    activeWorktreeId: worktreeId,
    activeWorkspaceExecutionHostId: 'ssh:box',
    projectGroups: [makeGroup(), makeGroup({ id: 'ssh-group', connectionId: 'box' })],
    folderWorkspaces: rows
  })
  Object.assign(window, {
    api: {
      folderWorkspaces: {
        update: async ({ statusOwner }: { statusOwner: { hostId: string } }) => ({
          ...(statusOwner.hostId === 'local' ? local : ssh),
          ...updates
        })
      }
    }
  })
  try {
    expect((await before.updateWorktreeMeta(worktreeId, updates)).ok).toBe(false)
    expect(await before.updateWorktreesMeta([{ worktreeId, updates }])).toEqual([])
    expect(useAppStore.getState().folderWorkspaces.map((row) => row.workspaceStatus)).toEqual([
      'todo',
      'qa'
    ])
  } finally {
    window.api = api
    useAppStore.setState(before, true)
  }
})

it.each([null, ssh])(
  'keeps a refused or stale SSH relocation retryable with a local twin (%s)',
  async (receipt) => {
    const api = window.api
    const before = useAppStore.getState()
    const source = { ...ssh, workspaceStatusRevision: 1 }
    const folderWorkspaces = [local, source]
    const columns = [todo]
    useAppStore.setState({
      projectGroups: [makeGroup(), makeGroup({ id: 'ssh-group', connectionId: 'box' })],
      folderWorkspaces,
      workspaceStatuses: columns,
      committedWorkspaceStatuses: columns
    })
    Object.assign(window, {
      api: {
        folderWorkspaces: { list: async () => folderWorkspaces },
        ui: { readHostWorkspaceStatuses: async () => columns }
      }
    })
    callRuntimeRpcMock.mockResolvedValue({ folderWorkspace: receipt })
    const removal = await removeQa(source, 'todo')
    try {
      const finish = (retry: boolean) => finishRemoval(removal, before.updateWorktreeMeta, retry)
      expect(await finish(false)).toBe('retry')
      expect(useAppStore.getState().folderWorkspaces.map((row) => row.workspaceStatus)).toEqual([
        'todo',
        'qa'
      ])
      expect(await finish(true)).toBe('retry')
      expect(JSON.parse(localStorage.getItem(removal.key) ?? 'null').cards).toMatchObject([
        { id: 'folder:same', hostId: 'ssh:box', workspaceStatus: 'qa' }
      ])
      useAppStore.setState({ folderWorkspaces: [source] })
      callRuntimeRpcMock.mockResolvedValue({
        folderWorkspace: { ...ssh, workspaceStatus: 'todo', workspaceStatusRevision: 2 }
      })
      expect(await finish(true)).toBe('done')
      expect(useAppStore.getState().getKnownWorktreeById('folder:same', 'ssh:box')).toMatchObject({
        workspaceStatus: 'todo',
        workspaceStatusRevision: 2
      })
      expect(localStorage.getItem(removal.key)).toBeNull()
    } finally {
      localStorage.removeItem(removal.key)
      window.api = api
      useAppStore.setState(before, true)
    }
  }
)

it('does not roll back a newer catalog when a failed write reads an older assignment', async () => {
  const api = window.api
  const started = deferred<void>()
  const stale = deferred<FolderWorkspace[]>()
  const moved = { ...ssh, workspaceStatus: 'completed', workspaceStatusRevision: 2 }
  useAppStore.setState({ folderWorkspaces: [ssh] })
  const list = vi
    .fn()
    .mockImplementationOnce(() => {
      started.resolve()
      return stale.promise
    })
    .mockResolvedValue([moved])
  Object.assign(window, { api: { folderWorkspaces: { list, update: async () => null } } })
  try {
    const store = useAppStore.getState()
    const saving = store.updateWorktreeMeta(
      'folder:same',
      { workspaceStatus: 'todo' },
      { executionHostId: 'ssh:box' }
    )
    await started.promise
    await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    stale.resolve([ssh])
    expect((await saving).ok).toBe(false)
    expect(useAppStore.getState().folderWorkspaces).toEqual([moved])
    list.mockResolvedValueOnce([{ ...ssh, comment: 'new' }])
    await store.fetchFolderWorkspaces({ runtimeEnvironmentId: null })
    expect(useAppStore.getState().folderWorkspaces).toMatchObject([
      { workspaceStatus: 'completed', workspaceStatusRevision: 2, comment: 'new' }
    ])
  } finally {
    window.api = api
  }
})

it.each([true, false])(
  'compensates a retired remote destination only for our own write (ours = %s)',
  async (ours) => {
    const api = window.api
    const before = useAppStore.getState()
    const host = 'runtime:env-remote'
    const source = makeFolderWorkspace({
      executionHostId: host,
      workspaceStatus: 'qa',
      connectionResolved: true
    })
    const moved: FolderWorkspace = {
      ...source,
      workspaceStatus: 'completed',
      workspaceStatusRevision: 1
    }
    const group = makeGroup({ executionHostId: host })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    replaceRuntimeEnvironmentRevisions([{ id: 'env-remote', createdAt: 1 }])
    let columns = [todo, { id: 'completed', label: 'Completed' }]
    useAppStore.setState({
      projectGroups: [group],
      folderWorkspaces: [source],
      workspaceStatuses: columns,
      committedWorkspaceStatuses: columns
    })
    Object.assign(window, {
      api: {
        runtimeEnvironments: { call: async () => createCompatibleRuntimeStatusResponse() },
        ui: { readHostWorkspaceStatuses: async () => columns }
      }
    })
    const removal = await removeQa(source, 'completed')
    try {
      const finish = (retry: boolean) => finishRemoval(removal, before.updateWorktreeMeta, retry)
      callRuntimeRpcMock.mockImplementation((_target, method, params) => {
        if (ours && method === 'folderWorkspace.update') {
          moved.workspaceStatusMoveId = params.relocateStatus.operationId
        }
        throw new Error('lost response')
      })
      expect(await finish(false)).toBe('retry')
      columns = [todo]
      let reconnect = true
      const twin = { ...source, connectionId: 'box' }
      let listed = [moved]
      callRuntimeRpcMock.mockImplementation((_target, method, params) => {
        if (method === 'projectGroup.list') {
          return { groups: [group] }
        }
        if (method === 'folderWorkspace.list') {
          if (reconnect) {
            advanceRuntimeEnvironmentConnectionGeneration('env-remote')
            reconnect = false
          }
          return { folderWorkspaces: listed }
        }
        return {
          folderWorkspace:
            params.relocateStatus.from === 'completed'
              ? { ...moved, workspaceStatus: 'todo', workspaceStatusRevision: 2 }
              : moved
        }
      })
      expect(await finish(true)).toBe('retry')
      expect(useAppStore.getState().folderWorkspaces).toEqual([source])
      // The same paired runtime can also list an SSH twin with the same id and creation time.
      for (listed of [[moved, twin], [twin, moved], [twin]]) {
        expect(await finish(true)).toBe('retry')
        expect(localStorage.getItem(removal.key)).not.toBeNull()
        expect(
          useAppStore.getState().folderWorkspaces.find((w) => w.connectionId === 'box')
        ).toMatchObject({ workspaceStatus: 'qa' })
      }
      listed = [moved]
      expect(await finish(true)).toBe('done')
      expect(useAppStore.getState().folderWorkspaces).toMatchObject([
        ours
          ? { workspaceStatus: 'todo', workspaceStatusRevision: 2 }
          : { workspaceStatus: 'completed', workspaceStatusRevision: 1 }
      ])
      expect(localStorage.getItem(removal.key)).toBeNull()
    } finally {
      localStorage.removeItem(removal.key)
      replaceRuntimeEnvironmentRevisions([])
      window.api = api
      useAppStore.setState(before, true)
      error.mockRestore()
      warn.mockRestore()
    }
  }
)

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

it('publishes folders after a failed group refresh without borrowing the cached host', async () => {
  const host = 'runtime:env-remote'
  const home = makeFolderWorkspace({ connectionId: null, connectionResolved: true })
  const previous = makeFolderWorkspace({
    connectionId: 'box',
    executionHostId: host,
    workspaceStatusRevision: 4
  })
  useAppStore.setState({
    projectGroups: [makeGroup({ executionHostId: host, connectionId: 'box' })],
    folderWorkspaces: [previous, { ...previous, id: 'legacy' }]
  })
  const { fetchFolderWorkspaces, getKnownWorktreeById } = useAppStore.getState()
  const strict = { ...SERVER, withGroups: true, requireAuthoritative: true }
  const groups = deferred<{ groups: ProjectGroup[] }>()
  callRuntimeRpcMock.mockImplementation((_target, method) =>
    method === 'projectGroup.list' ? groups.promise : { folderWorkspaces: [previous] }
  )
  const recovering = fetchFolderWorkspaces(strict)
  const folders = [home, makeFolderWorkspace({ id: 'legacy', workspaceStatus: 'todo' })]
  callRuntimeRpcMock.mockImplementation(async (_target, method) => {
    if (method === 'projectGroup.list') {
      throw new Error('groups offline')
    }
    return { folderWorkspaces: folders }
  })
  const unavailable = 'Could not confirm the folder workspace catalog'
  await expect(fetchFolderWorkspaces(strict)).rejects.toThrow(unavailable)
  groups.resolve({ groups: [makeGroup()] })
  await expect(recovering).rejects.toThrow(unavailable)
  expect(getKnownWorktreeById('folder:folder-1', host)?.pairedFolderHostId).toBe('local')
  expect(getKnownWorktreeById('folder:legacy', host)).toMatchObject({
    pairedFolderHostId: null,
    workspaceStatus: 'todo'
  })
})

it.each([
  { before: undefined, after: null },
  { before: undefined, after: 'box' },
  { before: null, after: 'box' },
  { before: 'old', after: 'box' }
])('keeps a deletion while the group changes from $before to $after', async ({ before, after }) => {
  const host = 'runtime:env-remote'
  const { fetchFolderWorkspaces, deleteFolderWorkspace } = useAppStore.getState()
  const options = { ...SERVER, withGroups: true }
  useAppStore.setState({ folderWorkspaces: [local] })
  const cached = before === undefined ? [] : [makeGroup({ connectionId: before })]
  callRuntimeRpcMock.mockImplementation((_target, method) =>
    method === 'projectGroup.list' ? { groups: cached } : { folderWorkspaces: [local] }
  )
  await fetchFolderWorkspaces(options)
  const groups = deferred<{ groups: ProjectGroup[] }>()
  const other = makeFolderWorkspace({ id: 'other' })
  let listed = [local, other]
  callRuntimeRpcMock.mockImplementation((_target, method) => {
    if (method === 'folderWorkspace.delete') {
      listed = [other]
      return { deleted: true }
    }
    return method === 'projectGroup.list' ? groups.promise : { folderWorkspaces: listed }
  })
  const refresh = fetchFolderWorkspaces(options)
  await flushMicrotasks()
  expect(await deleteFolderWorkspace('same', { executionHostId: host })).toBe(true)
  expect(useAppStore.getState().folderWorkspaces).toEqual([local])
  groups.resolve({ groups: [makeGroup({ connectionId: after })] })
  await refresh
  const shown = () => useAppStore.getState().folderWorkspaces
  expect(shown()).toMatchObject([local, { id: 'other', executionHostId: host }])
  const recreated = { ...local, createdAt: 1 }
  listed = [recreated, other]
  await fetchFolderWorkspaces({ ...options, requireAuthoritative: true })
  expect(shown()).toContainEqual(
    expect.objectContaining({ ...recreated, executionHostId: host, connectionId: after })
  )
})

it.each([local, ssh])('refuses duplicate folder ids with $executionHostId first', async (first) => {
  const executionHostId = 'runtime:env-remote'
  const { fetchFolderWorkspaces, deleteFolderWorkspace } = useAppStore.getState()
  useAppStore.setState({ folderWorkspaces: [local, ssh] })
  const folderWorkspaces = first === local ? [local, ssh] : [ssh, local]
  const refusal = new Error('selector_ambiguous')
  callRuntimeRpcMock.mockImplementation((_target, method) =>
    method === 'folderWorkspace.delete' ? Promise.reject(refusal) : { folderWorkspaces }
  )
  await fetchFolderWorkspaces(SERVER)
  const before = structuredClone(useAppStore.getState().folderWorkspaces)
  const paired = folderWorkspaces.map((row) => ({ ...row, executionHostId }))
  expect(before).toMatchObject([local, ssh, ...paired])
  expect(await deleteFolderWorkspace('same', { executionHostId })).toBe(false)
  expect(useAppStore.getState().folderWorkspaces).toEqual(before)
  await fetchFolderWorkspaces({ ...SERVER, requireAuthoritative: true })
  expect(useAppStore.getState().folderWorkspaces).toEqual(before)
})

it.each([local, ssh])(
  'keeps a new $executionHostId folder through an older list only',
  async (created) => {
    const api = window.api
    const list = deferred<FolderWorkspace[]>()
    const twin = created === local ? ssh : local
    useAppStore.setState({ folderWorkspaces: [twin] })
    Object.assign(window, {
      api: {
        folderWorkspaces: {
          list: () => list.promise,
          create: async () => ({ folderWorkspace: created })
        }
      }
    })
    try {
      const { fetchFolderWorkspaces, createFolderWorkspace } = useAppStore.getState()
      const options = { runtimeEnvironmentId: null }
      const refresh = fetchFolderWorkspaces(options)
      const { projectGroupId, name, folderPath } = created
      await createFolderWorkspace({ projectGroupId, name, folderPath }, options)
      list.resolve([twin])
      await refresh
      expect(useAppStore.getState().folderWorkspaces).toEqual([created, twin])
      await fetchFolderWorkspaces(options)
      expect(useAppStore.getState().folderWorkspaces).toEqual([twin])
    } finally {
      window.api = api
    }
  }
)

it.each([false, true])('keeps creations while groups load with cached rows: %s', async (cached) => {
  if (cached) {
    useAppStore.setState({
      folderWorkspaces: [makeFolderWorkspace({ id: 'removed', executionHostId: 'runtime:env-a' })]
    })
  }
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
    expect(useAppStore.getState().folderWorkspaces.map((w) => w.id)).toEqual([
      cached ? 'removed' : 'old'
    ])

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
    await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: 'env-a' })
    expect(useAppStore.getState().folderWorkspaces.map((w) => w.id)).toEqual(['old'])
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
