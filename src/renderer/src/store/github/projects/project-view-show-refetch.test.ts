// @vitest-environment happy-dom
import { create, type StateCreator } from 'zustand'
import { afterEach, expect, it, vi } from 'vitest'
import type { AppState } from '../../types'
import type { GitHubSlice } from '../github-slice-contract'
import { projectViewCacheKey, projectViewRequestKey } from '../cache/cache-identity'
import {
  acquireProviderRequestSlot,
  inflightProjectViewRequests,
  releaseProviderRequestSlot
} from '../requests/request-coordination'
import { createProjectActions } from './project-actions'
import {
  noteProjectViewProviderRead,
  projectViewBackgroundRefetchBlocked,
  projectViewProviderReadAt,
  projectViewRefetchCacheTime
} from './project-view-show-refetch'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  GitHubProjectTable,
  GitHubProjectFieldValue
} from '../../../../../shared/github/projects/project-types'
import type { GetProjectViewTableResult } from '../../../../../shared/github/projects/project-result-types'
import type { GitHubProjectMutationResult } from '../../../../../shared/github/projects/project-result-types'

const LOCAL = { kind: 'local' } as const

function requestKey(projectNumber: number, viewId: string): string {
  return projectViewRequestKey(
    {
      owner: 'acme',
      ownerType: 'organization',
      projectNumber,
      host: 'github.com',
      viewId
    },
    'local'
  )
}

function cacheKey(projectNumber: number, viewId: string): string {
  return projectViewCacheKey(
    'organization',
    'acme',
    projectNumber,
    viewId,
    undefined,
    'local',
    'github.com'
  )
}

function board(
  projectNumber: number,
  viewId: string,
  optionId: string,
  name: string
): GitHubProjectTable {
  return {
    project: {
      id: `proj-${projectNumber}`,
      host: 'github.com',
      owner: 'acme',
      ownerType: 'organization',
      number: projectNumber,
      title: 'Board',
      url: `https://github.com/orgs/acme/projects/${projectNumber}`
    },
    selectedView: {
      id: viewId,
      number: 1,
      name: 'View',
      layout: 'TABLE_LAYOUT',
      filter: '',
      fields: [
        {
          kind: 'single-select',
          id: 'status',
          name: 'Status',
          dataType: 'SINGLE_SELECT',
          options: [
            { id: 'todo', name: 'Todo', color: 'gray' },
            { id: 'doing', name: 'In progress', color: 'blue' },
            { id: 'review', name: 'In review', color: 'green' },
            { id: 'done', name: 'Done', color: 'purple' }
          ]
        }
      ],
      groupByFields: [],
      sortByFields: []
    },
    rows: [
      {
        id: 'item-1',
        itemType: 'ISSUE',
        content: {
          number: 1,
          title: 'Task',
          body: null,
          url: null,
          state: 'OPEN',
          stateReason: null,
          isDraft: null,
          repository: 'acme/orca',
          assignees: [],
          labels: [],
          parentIssue: null,
          issueType: null
        },
        fieldValuesByFieldId: {
          status: { kind: 'single-select', fieldId: 'status', optionId, name, color: 'gray' }
        },
        updatedAt: '2026-12-07T00:00:00Z',
        position: 0
      }
    ],
    totalCount: 1,
    parentFieldDropped: false
  }
}

function statusName(cache: AppState['projectViewCache'], key: string): string {
  const value: GitHubProjectFieldValue | undefined =
    cache[key]?.data?.rows[0]?.fieldValuesByFieldId.status
  return value?.kind === 'single-select' ? value.name : ''
}

type Harness = Pick<AppState, 'projectViewCache'> &
  Pick<
    GitHubSlice,
    'fetchProjectViewTable' | 'updateProjectFieldValue' | 'clearProjectFieldValue'
  > & {
    githubTaskCache: {
      observeProject: (table: GitHubProjectTable, target: RuntimeClientTarget) => void
    }
  }

function createHarness() {
  return create<Harness>()((set, get) => ({
    projectViewCache: {},
    githubTaskCache: {
      observeProject(_table: GitHubProjectTable, _target: RuntimeClientTarget) {}
    },
    ...createProjectActions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these actions only read projectViewCache and githubTaskCache.observeProject from the store.
      set as unknown as Parameters<StateCreator<AppState>>[0],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these actions only read projectViewCache and githubTaskCache.observeProject from the store.
      get as unknown as Parameters<StateCreator<AppState>>[1]
    )
  }))
}

function installGh(input: {
  getProjectViewTable: (args: { viewId?: string }) => Promise<GetProjectViewTableResult>
  updateProjectItemField: () => Promise<GitHubProjectMutationResult>
}): void {
  Object.assign(window, {
    api: {
      gh: {
        getProjectViewTable: input.getProjectViewTable,
        updateProjectItemField: input.updateProjectItemField
      }
    }
  })
}

const NOW = 1_700_000_000_000

afterEach(() => {
  inflightProjectViewRequests.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('cools down only the view whose provider read ran', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const store = createHarness()
  const viewA = requestKey(41, 'view-a')
  const viewB = requestKey(41, 'view-b')
  const keyB = cacheKey(41, 'view-b')
  store.setState({
    projectViewCache: {
      [keyB]: { data: board(41, 'view-b', 'todo', 'Todo'), fetchedAt: NOW }
    }
  })
  const getProjectViewTable = vi.fn(async () => ({
    ok: true as const,
    data: board(41, 'view-a', 'todo', 'Todo')
  }))
  installGh({
    getProjectViewTable,
    updateProjectItemField: async () => ({ ok: true })
  })

  await store.getState().fetchProjectViewTable(LOCAL, {
    owner: 'acme',
    ownerType: 'organization',
    projectNumber: 41,
    host: 'github.com',
    viewId: 'view-b'
  })
  expect(getProjectViewTable).not.toHaveBeenCalled()
  expect(projectViewBackgroundRefetchBlocked(viewB)).toBe(false)

  let release: (table: GitHubProjectTable) => void = () => {}
  const gate = new Promise<GitHubProjectTable>((resolve) => {
    release = resolve
  })
  getProjectViewTable.mockImplementation(async () => ({ ok: true, data: await gate }))
  const pending = store.getState().fetchProjectViewTable(
    LOCAL,
    {
      owner: 'acme',
      ownerType: 'organization',
      projectNumber: 41,
      host: 'github.com',
      viewId: 'view-a'
    },
    { force: true }
  )
  expect(projectViewBackgroundRefetchBlocked(viewA)).toBe(true)
  expect(projectViewBackgroundRefetchBlocked(viewB)).toBe(false)

  release(board(41, 'view-a', 'todo', 'Todo'))
  await pending
  expect(projectViewBackgroundRefetchBlocked(viewA)).toBe(true)
  expect(projectViewBackgroundRefetchBlocked(viewB)).toBe(false)
})

it('keeps an overlapping field write and still lets a manual refresh replace the table', async () => {
  const store = createHarness()
  const keyA = cacheKey(42, 'view-a')
  const keyB = cacheKey(42, 'view-b')
  store.setState({
    projectViewCache: {
      [keyA]: { data: board(42, 'view-a', 'todo', 'Todo'), fetchedAt: 1 },
      [keyB]: { data: board(42, 'view-b', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseWrite: (result: GitHubProjectMutationResult) => void = () => {}
  const write = new Promise<GitHubProjectMutationResult>((resolve) => {
    releaseWrite = resolve
  })
  const tables = [
    board(42, 'view-a', 'todo', 'Todo'),
    board(42, 'view-b', 'done', 'Done'),
    board(42, 'view-a', 'review', 'In review')
  ]
  let reads = 0
  installGh({
    getProjectViewTable: async () => {
      reads += 1
      const data = tables.shift()
      if (!data) {
        throw new Error('missing table')
      }
      return { ok: true, data }
    },
    updateProjectItemField: () => write
  })
  const args = {
    owner: 'acme',
    ownerType: 'organization' as const,
    projectNumber: 42,
    host: 'github.com'
  }
  const editing = store.getState().updateProjectFieldValue(keyA, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  expect(statusName(store.getState().projectViewCache, keyA)).toBe('In progress')
  const deferred = store
    .getState()
    .fetchProjectViewTable(LOCAL, { ...args, viewId: 'view-a' }, { force: true, background: true })
  await vi.waitFor(() => {
    expect(reads).toBe(1)
  })
  expect(statusName(store.getState().projectViewCache, keyA)).toBe('In progress')

  await store
    .getState()
    .fetchProjectViewTable(LOCAL, { ...args, viewId: 'view-b' }, { force: true, background: true })
  expect(statusName(store.getState().projectViewCache, keyB)).toBe('Done')
  expect(statusName(store.getState().projectViewCache, keyA)).toBe('In progress')

  releaseWrite({ ok: true })
  await editing
  await deferred
  expect(statusName(store.getState().projectViewCache, keyA)).toBe('In review')

  const manual = createHarness()
  const manualKey = cacheKey(43, 'view-a')
  manual.setState({
    projectViewCache: {
      [manualKey]: { data: board(43, 'view-a', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseManual: (result: GitHubProjectMutationResult) => void = () => {}
  const manualWrite = new Promise<GitHubProjectMutationResult>((resolve) => {
    releaseManual = resolve
  })
  installGh({
    getProjectViewTable: async () => ({ ok: true, data: board(43, 'view-a', 'done', 'Done') }),
    updateProjectItemField: () => manualWrite
  })
  const manualEdit = manual.getState().updateProjectFieldValue(manualKey, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  await manual.getState().fetchProjectViewTable(
    LOCAL,
    {
      owner: 'acme',
      ownerType: 'organization',
      projectNumber: 43,
      host: 'github.com',
      viewId: 'view-a'
    },
    { force: true }
  )
  expect(statusName(manual.getState().projectViewCache, manualKey)).toBe('Done')
  releaseManual({ ok: true })
  await manualEdit
})

it('applies a manual refresh that joins a background read during a field write', async () => {
  const store = createHarness()
  const key = cacheKey(44, 'view-a')
  store.setState({
    projectViewCache: {
      [key]: { data: board(44, 'view-a', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseWrite: (result: GitHubProjectMutationResult) => void = () => {}
  const write = new Promise<GitHubProjectMutationResult>((resolve) => {
    releaseWrite = resolve
  })
  let releaseTable: (table: GitHubProjectTable) => void = () => {}
  const tableGate = new Promise<GitHubProjectTable>((resolve) => {
    releaseTable = resolve
  })
  let reads = 0
  installGh({
    getProjectViewTable: async () => {
      reads += 1
      return { ok: true, data: await tableGate }
    },
    updateProjectItemField: () => write
  })
  const args = {
    owner: 'acme',
    ownerType: 'organization' as const,
    projectNumber: 44,
    host: 'github.com',
    viewId: 'view-a'
  }
  const editing = store.getState().updateProjectFieldValue(key, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  const background = store
    .getState()
    .fetchProjectViewTable(LOCAL, args, { force: true, background: true })
  const manual = store.getState().fetchProjectViewTable(LOCAL, args, { force: true })
  releaseTable(board(44, 'view-a', 'done', 'Done'))
  await manual
  expect(statusName(store.getState().projectViewCache, key)).toBe('Done')
  expect(reads).toBe(1)
  await background
  releaseWrite({ ok: true })
  await editing
  expect(statusName(store.getState().projectViewCache, key)).toBe('Done')
  expect(reads).toBe(1)
})

it('rereads after a field write that settles before the background snapshot returns', async () => {
  const store = createHarness()
  const key = cacheKey(45, 'view-a')
  store.setState({
    projectViewCache: {
      [key]: { data: board(45, 'view-a', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseTable: (table: GitHubProjectTable) => void = () => {}
  const tableGate = new Promise<GitHubProjectTable>((resolve) => {
    releaseTable = resolve
  })
  let reads = 0
  installGh({
    getProjectViewTable: async () => {
      reads += 1
      if (reads === 1) {
        return { ok: true, data: await tableGate }
      }
      return { ok: true, data: board(45, 'view-a', 'done', 'Done') }
    },
    updateProjectItemField: async () => ({ ok: true })
  })
  const args = {
    owner: 'acme',
    ownerType: 'organization' as const,
    projectNumber: 45,
    host: 'github.com',
    viewId: 'view-a'
  }
  const background = store
    .getState()
    .fetchProjectViewTable(LOCAL, args, { force: true, background: true })
  const editing = store.getState().updateProjectFieldValue(key, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  await editing
  expect(statusName(store.getState().projectViewCache, key)).toBe('In progress')
  releaseTable(board(45, 'view-a', 'todo', 'Todo'))
  await background
  expect(reads).toBe(2)
  expect(statusName(store.getState().projectViewCache, key)).toBe('Done')
})

it('returns the failure of a background reread deferred for a field write', async () => {
  const store = createHarness()
  const key = cacheKey(46, 'view-a')
  store.setState({
    projectViewCache: {
      [key]: { data: board(46, 'view-a', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseWrite: (result: GitHubProjectMutationResult) => void = () => {}
  const write = new Promise<GitHubProjectMutationResult>((resolve) => {
    releaseWrite = resolve
  })
  let reads = 0
  installGh({
    getProjectViewTable: async () => {
      reads += 1
      if (reads === 1) {
        return { ok: true, data: board(46, 'view-a', 'done', 'Done') }
      }
      return { ok: false as const, error: { type: 'network_error' as const, message: 'offline' } }
    },
    updateProjectItemField: () => write
  })
  const editing = store.getState().updateProjectFieldValue(key, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  const read = store.getState().fetchProjectViewTable(
    LOCAL,
    {
      owner: 'acme',
      ownerType: 'organization',
      projectNumber: 46,
      host: 'github.com',
      viewId: 'view-a'
    },
    { force: true, background: true }
  )
  await vi.waitFor(() => {
    expect(reads).toBe(1)
  })
  expect(statusName(store.getState().projectViewCache, key)).toBe('In progress')
  releaseWrite({ ok: true })
  const result = await read
  await editing
  expect(result).toEqual({ ok: false, error: { type: 'network_error', message: 'offline' } })
  expect(statusName(store.getState().projectViewCache, key)).toBe('In progress')
})

it('blocks a background reread on the newer of the provider read and the cached table', () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const view = requestKey(47, 'view-a')
  noteProjectViewProviderRead(view, NOW)
  expect(projectViewBackgroundRefetchBlocked(view, NOW + 46_000)).toBe(false)
  expect(projectViewBackgroundRefetchBlocked(view, NOW + 46_000, NOW + 44_000)).toBe(true)
  expect(projectViewBackgroundRefetchBlocked(view, NOW + 89_000, NOW + 44_000)).toBe(false)
  expect(projectViewBackgroundRefetchBlocked(requestKey(48, 'view-b'), NOW + 1_000, NOW)).toBe(true)
})

it('does not let a failed read extend the focus cooldown past the provider-read start', () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const view = requestKey(51, 'view-a')
  noteProjectViewProviderRead(view, NOW)
  const failedAt = NOW + 44_000
  const failed = {
    fetchedAt: failedAt,
    error: { type: 'network_error' as const, message: 'offline' }
  }
  expect(
    projectViewBackgroundRefetchBlocked(view, NOW + 46_000, projectViewRefetchCacheTime(failed))
  ).toBe(false)
  expect(
    projectViewBackgroundRefetchBlocked(view, NOW + 10_000, projectViewRefetchCacheTime(failed))
  ).toBe(true)
  expect(
    projectViewBackgroundRefetchBlocked(
      view,
      NOW + 46_000,
      projectViewRefetchCacheTime({ fetchedAt: failedAt })
    )
  ).toBe(true)
})

it('keeps a field edit when a background read started during that write and the write finishes first', async () => {
  const store = createHarness()
  const key = cacheKey(49, 'view-a')
  store.setState({
    projectViewCache: {
      [key]: { data: board(49, 'view-a', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseWrite: (result: GitHubProjectMutationResult) => void = () => {}
  const write = new Promise<GitHubProjectMutationResult>((resolve) => {
    releaseWrite = resolve
  })
  let releaseTable: (table: GitHubProjectTable) => void = () => {}
  const tableGate = new Promise<GitHubProjectTable>((resolve) => {
    releaseTable = resolve
  })
  let reads = 0
  installGh({
    getProjectViewTable: async () => {
      reads += 1
      if (reads === 1) {
        return { ok: true, data: await tableGate }
      }
      return { ok: true, data: board(49, 'view-a', 'done', 'Done') }
    },
    updateProjectItemField: () => write
  })
  const args = {
    owner: 'acme',
    ownerType: 'organization' as const,
    projectNumber: 49,
    host: 'github.com',
    viewId: 'view-a'
  }
  const editing = store.getState().updateProjectFieldValue(key, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  const background = store
    .getState()
    .fetchProjectViewTable(LOCAL, args, { force: true, background: true })
  await vi.waitFor(() => {
    expect(reads).toBe(1)
  })
  releaseWrite({ ok: true })
  await editing
  expect(statusName(store.getState().projectViewCache, key)).toBe('In progress')
  releaseTable(board(49, 'view-a', 'todo', 'Todo'))
  await background
  expect(reads).toBe(2)
  expect(statusName(store.getState().projectViewCache, key)).toBe('Done')
})

it('still applies a manual refresh that joins a background read after the field write succeeds', async () => {
  const store = createHarness()
  const key = cacheKey(50, 'view-a')
  store.setState({
    projectViewCache: {
      [key]: { data: board(50, 'view-a', 'todo', 'Todo'), fetchedAt: 1 }
    }
  })
  let releaseWrite: (result: GitHubProjectMutationResult) => void = () => {}
  const write = new Promise<GitHubProjectMutationResult>((resolve) => {
    releaseWrite = resolve
  })
  let releaseTable: (table: GitHubProjectTable) => void = () => {}
  const tableGate = new Promise<GitHubProjectTable>((resolve) => {
    releaseTable = resolve
  })
  let reads = 0
  installGh({
    getProjectViewTable: async () => {
      reads += 1
      if (reads === 1) {
        return { ok: true, data: await tableGate }
      }
      return { ok: true, data: board(50, 'view-a', 'review', 'In review') }
    },
    updateProjectItemField: () => write
  })
  const args = {
    owner: 'acme',
    ownerType: 'organization' as const,
    projectNumber: 50,
    host: 'github.com',
    viewId: 'view-a'
  }
  const editing = store.getState().updateProjectFieldValue(key, 'item-1', 'status', {
    kind: 'single-select',
    optionId: 'doing'
  })
  const background = store
    .getState()
    .fetchProjectViewTable(LOCAL, args, { force: true, background: true })
  const manual = store.getState().fetchProjectViewTable(LOCAL, args, { force: true })
  await vi.waitFor(() => {
    expect(reads).toBe(1)
  })
  releaseWrite({ ok: true })
  await editing
  releaseTable(board(50, 'view-a', 'done', 'Done'))
  await manual
  expect(statusName(store.getState().projectViewCache, key)).toBe('Done')
  expect(reads).toBe(1)
  await background
  expect(statusName(store.getState().projectViewCache, key)).toBe('Done')
  expect(reads).toBe(1)
})

it('cools down from the provider call, and stays blocked while that read waits for a slot', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  const store = createHarness()
  const key = cacheKey(52, 'view-a')
  const view = requestKey(52, 'view-a')
  const seeded = { data: board(52, 'view-a', 'todo', 'Todo'), fetchedAt: NOW - 120_000 }
  store.setState({
    projectViewCache: {
      [key]: seeded
    }
  })
  const providerSlots = 8
  for (let slot = 0; slot < providerSlots; slot += 1) {
    await acquireProviderRequestSlot()
  }
  let markStarted: () => void = () => {}
  const started = new Promise<void>((resolve) => {
    markStarted = resolve
  })
  let releaseRead: (result: GetProjectViewTableResult) => void = () => {}
  const readGate = new Promise<GetProjectViewTableResult>((resolve) => {
    releaseRead = resolve
  })
  const offline: GetProjectViewTableResult = {
    ok: false,
    error: { type: 'network_error', message: 'offline' }
  }
  installGh({
    getProjectViewTable: async () => {
      markStarted()
      return readGate
    },
    updateProjectItemField: async () => ({ ok: true })
  })
  let pending: Promise<GetProjectViewTableResult> | undefined
  let handedOff = false
  try {
    pending = store.getState().fetchProjectViewTable(
      LOCAL,
      {
        owner: 'acme',
        ownerType: 'organization',
        projectNumber: 52,
        host: 'github.com',
        viewId: 'view-a'
      },
      { force: true, background: true }
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(projectViewProviderReadAt(view)).toBeUndefined()
    vi.setSystemTime(NOW + 50_000)
    expect(
      projectViewBackgroundRefetchBlocked(view, NOW + 50_000, projectViewRefetchCacheTime(seeded))
    ).toBe(true)
    releaseProviderRequestSlot()
    handedOff = true
    await started
    expect(projectViewProviderReadAt(view)).toBe(NOW + 50_000)
    vi.setSystemTime(NOW + 51_000)
    releaseRead(offline)
    await pending
    const failed = store.getState().projectViewCache[key]
    if (!failed?.error) {
      throw new Error('missing project view error')
    }
    expect(inflightProjectViewRequests.has(view)).toBe(false)
    expect(
      projectViewBackgroundRefetchBlocked(view, NOW + 51_000, projectViewRefetchCacheTime(failed))
    ).toBe(true)
    expect(
      projectViewBackgroundRefetchBlocked(view, NOW + 95_000, projectViewRefetchCacheTime(failed))
    ).toBe(false)
  } finally {
    if (pending && !handedOff) {
      releaseProviderRequestSlot()
    }
    releaseRead(offline)
    await pending?.catch(() => undefined)
    for (let slot = 0; slot < providerSlots - 1; slot += 1) {
      releaseProviderRequestSlot()
    }
  }
})
