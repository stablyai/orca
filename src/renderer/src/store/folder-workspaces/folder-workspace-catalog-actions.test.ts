// @vitest-environment happy-dom

import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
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

const shown = () => useAppStore.getState().folderWorkspaces
const shownIds = () => shown().map((row) => row.id)
type Answer = { folderWorkspaces: FolderWorkspace[] }
const SERVER = { runtimeEnvironmentId: 'env-remote' }
const host = 'runtime:env-remote'
const strictRead = { ...SERVER, withGroups: true, requireAuthoritative: true }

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

const deferred = <T>() => Promise.withResolvers<T>()

async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 30; turn += 1) {
    await Promise.resolve()
  }
}

beforeEach(() => {
  onTestFinished(() => void vi.unstubAllGlobals())
  callRuntimeRpcMock.mockReset()
  useAppStore.setState({
    projectGroups: [],
    folderWorkspaces: [],
    folderWorkspaceCatalogByHost: {},
    restoredRuntimeHostIdByWorkspaceSessionKey: {},
    removedRuntimeEnvironmentIds: new Set()
  })
})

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
      const pending = fetchFolderWorkspaces(strictRead)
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
    const refresh = () => before.fetchFolderWorkspaces(strictRead)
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
    expect(shown().map((row) => row.workspaceStatus)).toEqual(['todo', 'qa'])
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
      expect(shown().map((row) => row.workspaceStatus)).toEqual(['todo', 'qa'])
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
      expect(shown()).toEqual([source])
      // The same paired runtime can also list an SSH twin with the same id and creation time.
      for (listed of [[moved, twin], [twin, moved], [twin]]) {
        expect(await finish(true)).toBe('retry')
        expect(localStorage.getItem(removal.key)).not.toBeNull()
        expect(shown().find((w) => w.connectionId === 'box')).toMatchObject({
          workspaceStatus: 'qa'
        })
      }
      listed = [moved]
      expect(await finish(true)).toBe('done')
      expect(shown()).toMatchObject([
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
  const first = deferred<Answer>()
  const next = deferred<Answer>()
  callRuntimeRpcMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise)
  const store = useAppStore.getState()

  let settled = false
  const opening = store.fetchFolderWorkspaces(SERVER).then(() => {
    settled = true
    return shownIds()
  })
  // The server's own change notice re-reads the same list while the first read is out.
  const refreshing = store.fetchFolderWorkspaces(SERVER)
  const older = makeFolderWorkspace({ id: 'older' })
  first.resolve({ folderWorkspaces: [older] })
  await flushMicrotasks()
  expect(settled).toBe(false)
  expect(shownIds()).toEqual([])

  next.resolve({ folderWorkspaces: [older, makeFolderWorkspace({ id: 'bot-home' })] })
  expect(await opening).toEqual(['older', 'bot-home'])
  await refreshing
})

it('publishes folders after a failed group refresh without borrowing the cached host', async () => {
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
  const groups = deferred<{ groups: ProjectGroup[] }>()
  callRuntimeRpcMock.mockImplementation((_target, method) =>
    method === 'projectGroup.list' ? groups.promise : { folderWorkspaces: [previous] }
  )
  const recovering = fetchFolderWorkspaces(strictRead)
  const folders = [home, makeFolderWorkspace({ id: 'legacy', workspaceStatus: 'todo' })]
  callRuntimeRpcMock.mockImplementation(async (_target, method) => {
    if (method === 'projectGroup.list') {
      throw new Error('groups offline')
    }
    return { folderWorkspaces: folders }
  })
  const unavailable = 'Could not confirm the folder workspace catalog'
  await expect(fetchFolderWorkspaces(strictRead)).rejects.toThrow(unavailable)
  groups.resolve({ groups: [makeGroup()] })
  await expect(recovering).rejects.toThrow(unavailable)
  expect(getKnownWorktreeById('folder:folder-1', host)?.pairedFolderHostId).toBe('local')
  expect(getKnownWorktreeById('folder:legacy', host)).toMatchObject({
    pairedFolderHostId: null,
    workspaceStatus: 'todo'
  })
})

const siblingHost = 'runtime:env-other'
const neighbors: FolderWorkspace[] = [local, ssh, { ...local, executionHostId: siblingHost }]
const expectedDelete = [{ host: 'runtime:env-remote', folderWorkspaceId: 'same' }]
const otherFolder = makeFolderWorkspace({ id: 'other' })

function setupFolderDeletion(remote: FolderWorkspace[], readGroups?: () => unknown) {
  const sibling = [local]
  const catalogs = new Map<string, FolderWorkspace[]>([
    [host, remote],
    [siblingHost, sibling],
    ['local', [local, ssh]]
  ])
  const deletions: { host: string; folderWorkspaceId?: string }[] = []
  const remove = (to: string, { folderWorkspaceId }: { folderWorkspaceId?: string } = {}) => {
    deletions.push({ host: to, folderWorkspaceId })
    const rows = catalogs.get(to) ?? []
    const matches = rows.filter((row) => row.id === folderWorkspaceId)
    if (matches.length > 1) {
      throw new Error('selector_ambiguous')
    }
    if (matches.length === 1) {
      rows.splice(rows.indexOf(matches[0]), 1)
    }
    return { deleted: matches.length === 1 }
  }
  vi.stubGlobal('api', { folderWorkspaces: { delete: remove.bind(null, 'local') } })
  callRuntimeRpcMock.mockImplementation(async (target: RuntimeClientTarget, method, params) => {
    const to = target.kind === 'environment' ? `runtime:${target.environmentId}` : 'local'
    if (method === 'folderWorkspace.list') {
      return { folderWorkspaces: [...(catalogs.get(to) ?? [])] }
    }
    if (method === 'folderWorkspace.delete') {
      return remove(to, params)
    }
    return method === 'projectGroup.list' ? readGroups?.() : undefined
  })
  useAppStore.setState({ folderWorkspaces: [...neighbors] })
  return { deletions, sibling }
}

it.each([
  { before: undefined, after: null },
  { before: undefined, after: 'box' },
  { before: null, after: 'box' },
  { before: 'old', after: 'box' }
])('keeps a deletion while the group changes from $before to $after', async ({ before, after }) => {
  const { fetchFolderWorkspaces, deleteFolderWorkspace } = useAppStore.getState()
  const options = { ...SERVER, withGroups: true }
  const listed = [local]
  const groups = deferred<{ groups: ProjectGroup[] }>()
  const cached = before === undefined ? [] : [makeGroup({ connectionId: before })]
  const readGroups = vi.fn(() => groups.promise).mockResolvedValueOnce({ groups: cached })
  const { deletions, sibling } = setupFolderDeletion(listed, readGroups)
  await fetchFolderWorkspaces(options)
  expect(shown().at(-1)?.connectionId).toBe(before)
  listed.push(otherFolder)
  const refresh = fetchFolderWorkspaces(options)
  await flushMicrotasks()
  expect(await deleteFolderWorkspace('same', { executionHostId: host })).toBe(true)
  expect(deletions).toEqual(expectedDelete)
  expect(listed).toEqual([otherFolder])
  expect(sibling).toEqual([local])
  expect(shown()).toEqual(neighbors)
  groups.resolve({ groups: [makeGroup({ connectionId: after })] })
  await refresh
  expect(shown()).toMatchObject([...neighbors, { id: 'other', executionHostId: host }])
  listed.push({ ...local, createdAt: 1 })
  await fetchFolderWorkspaces(strictRead)
  expect(shown()).toMatchObject([
    ...neighbors,
    { id: 'other', executionHostId: host },
    { ...local, createdAt: 1, executionHostId: host, connectionId: after }
  ])
})

it.each([
  { rows: [local, ssh], stale: false },
  { rows: [ssh, local], stale: false },
  { rows: [local], stale: true }
])(
  'refuses duplicates ($rows.0.executionHostId first, stale = $stale)',
  async ({ rows, stale }) => {
    const { fetchFolderWorkspaces, deleteFolderWorkspace } = useAppStore.getState()
    const listed = [...rows, otherFolder]
    const { deletions, sibling } = setupFolderDeletion(listed)
    await fetchFolderWorkspaces(SERVER)
    const before = structuredClone(shown())
    expect(before).toMatchObject([
      ...neighbors,
      ...listed.map((row) => ({ ...row, executionHostId: host }))
    ])
    if (stale) {
      listed.push(ssh)
      const error = vi.spyOn(console, 'error').mockImplementationOnce(() => {})
      onTestFinished(() => error.mockRestore())
    }
    expect(await deleteFolderWorkspace('same', { executionHostId: host })).toBe(false)
    expect(deletions).toEqual(stale ? expectedDelete : [])
    expect(sibling).toEqual([local])
    expect(shown()).toEqual(before)
    await fetchFolderWorkspaces({ ...SERVER, requireAuthoritative: true })
    expect(shown()).toEqual(stale ? [...before, { ...ssh, executionHostId: host }] : before)
  }
)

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
    expect(shownIds()).toEqual([cached ? 'removed' : 'old'])

    await useAppStore
      .getState()
      .createFolderWorkspace(
        { projectGroupId: 'g-a', name: 'New', folderPath: '/tmp/new' },
        { runtimeEnvironmentId: 'env-a' }
      )
    groupsRead.resolve({ groups: [makeGroup({ id: 'g-a', name: 'Group A' })] })
    await refresh

    expect(shownIds()).toEqual(['created', 'old'])
    expect(
      getRenderableFolderWorkspaces(shown(), useAppStore.getState().projectGroups).map((pair) => [
        pair.folderWorkspace.id,
        pair.projectGroup.name
      ])
    ).toEqual([
      ['created', 'Group A'],
      ['old', 'Group A']
    ])
    await useAppStore.getState().fetchFolderWorkspaces({ runtimeEnvironmentId: 'env-a' })
    expect(shownIds()).toEqual(['old'])
  } finally {
    useAppStore.setState({ fetchRuntimeEnvironmentRepos: origFetchRepos })
  }
})

it('keeps restored owners when either list fails and clears them when a newer read lands', async () => {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  const slowGroups = deferred<{ groups: ProjectGroup[] }>()
  const slowFolders = deferred<Answer>()

  vi.stubGlobal('api', {
    runtimeEnvironments: {
      list: async () => [{ id: 'env-ok' }, { id: 'env-no-groups' }, { id: 'env-no-folders' }]
    },
    projectGroups: { list: async () => [] },
    folderWorkspaces: { list: async () => [] }
  })

  callRuntimeRpcMock.mockImplementation(async ({ environmentId }, method) => {
    if (method === 'projectGroup.list') {
      if (environmentId === 'env-no-groups') {
        return slowGroups.promise
      }
      return { groups: [makeGroup({ id: environmentId === 'env-ok' ? 'g-ok' : 'g-nf' })] }
    }
    return environmentId === 'env-no-folders' ? slowFolders.promise : { folderWorkspaces: [] }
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
