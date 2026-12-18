// Drives the real desktop create path (createWebRuntimeSessionBrowserTabOnHost,
// Server (streamed) placement) with a synthetic RPC transport and store.
// Explicit staged closes go through closeWorkspaceBrowserTab, the funnel the
// tab strip X, keyboard close commands, and bulk closes all share. No real
// client, runtime, or host is contacted.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import type {
  CreateWebRuntimeSessionBrowserTabArgs,
  WebRuntimeBrowserCreationFailureInfo
} from './web-runtime-browser-creation-context'
import type * as FrameDrawnCreate from './web-runtime-browser-frame-drawn-create'

type Handle = { environmentId: string; remotePageId: string; staged?: true }
type RpcParams = { page?: string; [key: string]: unknown }
type RpcCall = { method: string; params: RpcParams }
type RpcArgs = { method: string; params: RpcParams }

type FakePage = { id: string; url?: string; worktreeId?: string }
type FakeUnifiedTab = {
  id: string
  contentType: string
  entityId: string
  groupId?: string
}
type FakeState = {
  browserTabsByWorktree: Record<string, { id: string }[]>
  browserPagesByWorkspace: Record<string, FakePage[]>
  remoteBrowserPageHandlesByPageId: Record<string, Handle>
  unifiedTabsByWorktree: Record<string, FakeUnifiedTab[]>
  groupsByWorktree: Record<string, unknown>
  activeBrowserTabIdByWorktree: Record<string, unknown>
  activeFileIdByWorktree: Record<string, unknown>
  activeGroupIdByWorktree: Record<string, unknown>
  activeTabTypeByWorktree: Record<string, unknown>
  activeWorktreeId: string
  activeWorkspaceExecutionHostId: string | undefined
  activeTabType: string
  settings: { browserClientHostedRemoteEnabled: boolean }
  runtimeStatusByEnvironmentId: Map<string, { status: { capabilities: string[] } }>
  createBrowserTab: (
    worktreeId: string,
    url: string,
    opts: { browserPageId: string }
  ) => { id: string }
  setRemoteBrowserPageHandle: (pageId: string, handle: Handle) => void
  removeRemoteBrowserPageHandle: (pageId: string) => void
  closeBrowserTab: (workspaceId: string, options?: { reason?: string }) => void
  closeUnifiedTab: (tabId: string, options?: unknown) => void
  recordClientHostedBrowserCloseIntents: (closes: unknown[]) => void
  removedRuntimeEnvironmentIds: Set<string>
  setActiveWorktree: () => void
  closeEmptyGroup: () => void
}

const H = vi.hoisted(() => {
  const listeners = new Set<(state: FakeState, previous: FakeState) => void>()
  const holder = {
    state: undefined as FakeState | undefined,
    listeners,
    rpcCalls: [] as RpcCall[],
    rpcImpl: undefined as ((args: RpcArgs) => Promise<unknown>) | undefined,
    refreshImpl: undefined as ((...args: unknown[]) => void | Promise<void>) | undefined,
    settleHook: undefined as (() => void | Promise<void>) | undefined,
    lastProvisional: undefined as string | undefined,
    notify: () => {
      if (!holder.state) {
        return
      }
      const state = holder.state
      for (const listener of listeners) {
        listener(state, state)
      }
    }
  }
  return holder
})

function fakeState(): FakeState {
  if (!H.state) {
    throw new Error('fake store not installed')
  }
  return H.state
}

function lastProvisional(): string {
  if (!H.lastProvisional) {
    throw new Error('no browser.tabCreate captured yet')
  }
  return H.lastProvisional
}

function removeWorkspace(workspaceId: string): void {
  const state = fakeState()
  for (const worktreeId of Object.keys(state.browserTabsByWorktree)) {
    state.browserTabsByWorktree[worktreeId] = (
      state.browserTabsByWorktree[worktreeId] ?? []
    ).filter((tab) => tab.id !== workspaceId)
    state.unifiedTabsByWorktree[worktreeId] = (
      state.unifiedTabsByWorktree[worktreeId] ?? []
    ).filter((tab) => tab.entityId !== workspaceId)
  }
  for (const page of state.browserPagesByWorkspace[workspaceId] ?? []) {
    delete state.remoteBrowserPageHandlesByPageId[page.id]
  }
  delete state.browserPagesByWorkspace[workspaceId]
}

function makeState(): FakeState {
  const state: FakeState = {
    browserTabsByWorktree: {},
    browserPagesByWorkspace: {},
    remoteBrowserPageHandlesByPageId: {},
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeBrowserTabIdByWorktree: {},
    activeFileIdByWorktree: {},
    activeGroupIdByWorktree: {},
    activeTabTypeByWorktree: {},
    activeWorktreeId: 'wt-1',
    activeWorkspaceExecutionHostId: undefined,
    activeTabType: 'terminal',
    settings: { browserClientHostedRemoteEnabled: false },
    runtimeStatusByEnvironmentId: new Map([
      [
        'env-1',
        {
          status: {
            capabilities: [
              BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
              BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY
            ]
          }
        }
      ]
    ]),
    createBrowserTab: (worktreeId, url, opts) => {
      const pageId = opts.browserPageId
      const workspaceId = `ws-${pageId}`
      state.browserTabsByWorktree[worktreeId] = [
        ...(state.browserTabsByWorktree[worktreeId] ?? []).filter((tab) => tab.id !== workspaceId),
        { id: workspaceId }
      ]
      state.browserPagesByWorkspace[workspaceId] = [{ id: pageId, url, worktreeId }]
      state.unifiedTabsByWorktree[worktreeId] = [
        ...(state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
          (tab) => tab.entityId !== workspaceId
        ),
        { id: `tab-${pageId}`, contentType: 'browser', entityId: workspaceId, groupId: 'g1' }
      ]
      H.notify()
      return { id: workspaceId }
    },
    setRemoteBrowserPageHandle: (pageId, handle) => {
      state.remoteBrowserPageHandlesByPageId[pageId] = { ...handle }
    },
    removeRemoteBrowserPageHandle: (pageId) => {
      delete state.remoteBrowserPageHandlesByPageId[pageId]
    },
    // Local row removal only; host retirement is the create checkpoint's job
    // for staged tabs, exactly as the production plan intends.
    closeBrowserTab: (workspaceId) => {
      removeWorkspace(workspaceId)
      H.notify()
    },
    closeUnifiedTab: (tabId) => {
      for (const worktreeId of Object.keys(state.unifiedTabsByWorktree)) {
        state.unifiedTabsByWorktree[worktreeId] = (
          state.unifiedTabsByWorktree[worktreeId] ?? []
        ).filter((tab) => tab.id !== tabId)
      }
      H.notify()
    },
    recordClientHostedBrowserCloseIntents: () => {},
    removedRuntimeEnvironmentIds: new Set<string>(),
    setActiveWorktree: () => {},
    closeEmptyGroup: () => {}
  }
  return state
}

const useAppStore = {
  getState: () => fakeState(),
  subscribe: (listener: (state: FakeState, previous: FakeState) => void) => {
    H.listeners.add(listener)
    return () => {
      H.listeners.delete(listener)
    }
  }
}

vi.mock('@/store/index', () => ({ useAppStore }))
vi.mock('@/store', () => ({ useAppStore }))
vi.mock('../../../store/index', () => ({ useAppStore }))
// Delegated host close settlement is outside the cancellation behavior under test.
vi.mock('../../web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  closeWebRuntimeSessionTab: vi.fn(async () => 'applied' as const)
}))
vi.mock('../../web-session-tabs-sync/inventory/web-runtime-session-snapshot', () => ({
  refreshWebRuntimeSessionTabsSnapshot: async (...args: unknown[]) => {
    await H.refreshImpl?.(...args)
  }
}))
// Webview DOM disposal is outside the cancellation behavior under test.
vi.mock('@/store/slices/browser/cleanup/browser-webview-cleanup', () => ({
  destroyWorkspaceWebviews: () => {},
  destroyWebviewsRemovedFromStore: (previousIds: ReadonlySet<string>) => new Set(previousIds),
  destroyRemovedBrowserWebview: () => {},
  collectBrowserWebviewIds: () => new Set<string>()
}))
vi.mock('./web-runtime-browser-frame-drawn-create', async (importOriginal) => {
  const actual = await importOriginal<typeof FrameDrawnCreate>()
  type Settle = typeof actual.settleFrameDrawnBrowserCreate
  return {
    ...actual,
    settleFrameDrawnBrowserCreate: async (...args: Parameters<Settle>) => {
      await H.settleHook?.()
      return actual.settleFrameDrawnBrowserCreate(...args)
    }
  }
})

const { createWebRuntimeSessionBrowserTabOnHost } = await import('./web-runtime-browser-creation')
const { closeWorkspaceBrowserTab } =
  await import('@/lib/browser/workspace/workspace-browser-tab-close')
const { setFrameDrawnServerWorkspaces } =
  await import('../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set')
const { bindAppRuntimeStatusStore } =
  await import('@/store/slices/runtime-status/views/app-runtime-status-binding')
bindAppRuntimeStatusStore(useAppStore as never)

function stagedWorkspaceFor(provisionalPageId: string): string | undefined {
  const state = fakeState()
  for (const workspaceId of Object.keys(state.browserPagesByWorkspace)) {
    for (const page of state.browserPagesByWorkspace[workspaceId] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (handle?.staged === true && handle.remotePageId === provisionalPageId) {
        return workspaceId
      }
    }
  }
  return undefined
}

/** Explicit user X on the staged tab, through the workspace close funnel. */
function userCloseStaged(provisionalPageId: string): void {
  const workspaceId = stagedWorkspaceFor(provisionalPageId)
  if (!workspaceId) {
    throw new Error(`no staged workspace for ${provisionalPageId}`)
  }
  const state = fakeState()
  const worktreeId = Object.keys(state.browserTabsByWorktree).find((wt) =>
    (state.browserTabsByWorktree[wt] ?? []).some((tab) => tab.id === workspaceId)
  )
  if (!worktreeId) {
    throw new Error(`no worktree for staged workspace ${workspaceId}`)
  }
  const tabId = state.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => tab.entityId === workspaceId
  )?.id
  closeWorkspaceBrowserTab(worktreeId, workspaceId, tabId)
}

function addRow(args: {
  worktreeId: string
  workspaceId: string
  pageId: string
  handle: Handle
  groupId?: string
}): void {
  const state = fakeState()
  state.browserTabsByWorktree[args.worktreeId] = [
    ...(state.browserTabsByWorktree[args.worktreeId] ?? []).filter(
      (tab) => tab.id !== args.workspaceId
    ),
    { id: args.workspaceId }
  ]
  state.browserPagesByWorkspace[args.workspaceId] = [
    { id: args.pageId, url: 'about:blank', worktreeId: args.worktreeId }
  ]
  state.remoteBrowserPageHandlesByPageId[args.pageId] = { ...args.handle }
  state.unifiedTabsByWorktree[args.worktreeId] = [
    ...(state.unifiedTabsByWorktree[args.worktreeId] ?? []).filter(
      (tab) => tab.entityId !== args.workspaceId
    ),
    {
      id: `tab-${args.workspaceId}`,
      contentType: 'browser',
      entityId: args.workspaceId,
      groupId: args.groupId ?? 'g1'
    }
  ]
  H.notify()
}

/** Host snapshot adoption mid-create: this create's staged row replaced by the host's own row. */
function adoptInto(args: {
  provisionalPageId: string
  remotePageId: string
  environmentId?: string
  worktreeId?: string
}): void {
  const staged = stagedWorkspaceFor(args.provisionalPageId)
  if (staged) {
    removeWorkspace(staged)
  }
  addRow({
    worktreeId: args.worktreeId ?? 'wt-1',
    workspaceId: `ws-${args.remotePageId}`,
    pageId: `page-${args.remotePageId}`,
    handle: {
      environmentId: args.environmentId ?? 'env-1',
      remotePageId: args.remotePageId
    }
  })
}

/** Simulate the host snapshot following a tabClose: the closed page's row disappears. */
function removeAdoptedRowForRemote(remotePageId: string): void {
  const state = fakeState()
  for (const [pageId, handle] of Object.entries(state.remoteBrowserPageHandlesByPageId)) {
    if (handle.remotePageId === remotePageId) {
      const workspaceId = Object.keys(state.browserPagesByWorkspace).find((ws) =>
        (state.browserPagesByWorkspace[ws] ?? []).some((page) => page.id === pageId)
      )
      if (workspaceId) {
        removeWorkspace(workspaceId)
      }
    }
  }
}

function installRpc(impl: (args: RpcArgs) => Promise<unknown>): void {
  H.rpcImpl = impl
  Object.assign(globalThis, {
    window: {
      api: {
        runtimeEnvironments: {
          call: async (args: RpcArgs) => {
            H.rpcCalls.push(args)
            return H.rpcImpl?.(args)
          },
          prepareBrowserClientHostPlacement: async () => {
            throw new Error('prepare must be skipped for server placement')
          }
        }
      }
    }
  })
}

function tabCloseCalls(): RpcCall[] {
  return H.rpcCalls.filter((call) => call.method === 'browser.tabClose')
}
function tabClosePages(): (string | undefined)[] {
  return tabCloseCalls().map((call) => call.params.page)
}

async function runCreate(overrides: Partial<CreateWebRuntimeSessionBrowserTabArgs> = {}) {
  const failures: WebRuntimeBrowserCreationFailureInfo[] = []
  const materialized: string[] = []
  const result = await createWebRuntimeSessionBrowserTabOnHost(
    {
      worktreeId: 'wt-1',
      environmentId: 'env-1',
      placementPreference: 'server',
      focusOnCreate: false,
      selectWorktree: false,
      url: 'about:blank',
      onFailure: (info) => failures.push(info),
      onMaterialized: (remotePageId) => materialized.push(remotePageId),
      ...overrides
    },
    'env-1'
  )
  return { result, failures, materialized }
}

const okCreate =
  (browserPageId: string) =>
  async (args: RpcArgs): Promise<unknown> => {
    if (args.method === 'browser.tabCreate') {
      if (args.params.page) {
        H.lastProvisional = args.params.page
      }
      return { ok: true, result: { browserPageId } }
    }
    if (args.method === 'browser.tabClose') {
      if (args.params.page) {
        removeAdoptedRowForRemote(args.params.page)
      }
      return { ok: true, result: { closed: true } }
    }
    if (args.method === 'browser.goto') {
      return { ok: true, result: {} }
    }
    throw new Error(`unexpected RPC ${args.method}`)
  }

function captureProvisional(args: RpcArgs): string {
  const provisional = args.params.page
  if (!provisional) {
    throw new Error('browser.tabCreate without a provisional page id')
  }
  H.lastProvisional = provisional
  return provisional
}

beforeEach(() => {
  H.state = makeState()
  H.rpcCalls.length = 0
  H.rpcImpl = undefined
  H.refreshImpl = undefined
  H.settleHook = undefined
  H.lastProvisional = undefined
  H.listeners.clear()
})

afterEach(() => {
  setFrameDrawnServerWorkspaces('env-1', new Set())
})

it('P1: X, then same-create snapshot adoption, then create reply still cancels and closes the host page', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(false)
  expect(materialized).toEqual([])
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  // The X sends no host close for a staged tab; checkpoint cleanup must
  // retire the adopted host page exactly once.
  expect(tabClosePages().filter((page) => page === 'M')).toEqual(['M'])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)

it('no X: adoption landing mid-RPC (host-minted id) still succeeds with no tabClose', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(true)
  expect(materialized).toEqual(['M'])
  expect(failures).toEqual([])
  expect(tabCloseCalls()).toEqual([])
}, 15000)

it('genuine user close mid-RPC still cancels and closes the host page', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)

it('service failure: an adopted provisional page is closed by cleanup, not retained', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      // Host honoured the known-id and adoption cleared the staged flag,
      // but the RPC still answers failure (unknown outcome).
      fakeState().remoteBrowserPageHandlesByPageId[provisional] = {
        environmentId: 'env-1',
        remotePageId: provisional
      }
      H.notify()
      throw Object.assign(new Error('host exploded'), { code: 'runtime_error' })
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'create', code: 'runtime_error' }])
  expect(tabClosePages()).toEqual([lastProvisional()])
}, 15000)

it('frame-drawn settle checkpoint: settle discarding the staged row is not a user close', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  H.settleHook = () => {
    adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'M' })
  }
  installRpc(okCreate('M'))
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(true)
  expect(materialized).toEqual(['M'])
  expect(failures).toEqual([])
  expect(tabCloseCalls()).toEqual([])
}, 15000)

it('post-materialization checkpoint: adoption during snapshot refresh is not a user close', async () => {
  H.refreshImpl = () => {
    adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'M' })
  }
  installRpc(okCreate('M'))
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(true)
  expect(materialized).toEqual(['M'])
  expect(failures).toEqual([])
  expect(tabCloseCalls()).toEqual([])
}, 15000)

it('P1 frame-drawn: X before adoption still cancels at the first checkpoint', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)

it('X then create RPC rejection: cleanup still retires the provisional page', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      throw Object.assign(new Error('host exploded'), { code: 'runtime_error' })
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'create', code: 'runtime_error' }])
  expect(tabClosePages()).toEqual([lastProvisional()])
}, 15000)

it('X during snapshot refresh, then refresh throws: failure cleanup still retires the host page', async () => {
  let refreshes = 0
  H.refreshImpl = () => {
    refreshes += 1
    if (refreshes === 1) {
      // Rehome already pointed the staged handle at M; X closes it for real.
      userCloseStaged('M')
      throw Object.assign(new Error('snapshot exploded'), { code: 'runtime_error' })
    }
  }
  installRpc(okCreate('M'))
  const { result, failures } = await runCreate()
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'runtime_error' }])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)

it('initial navigation: X during the follow-up goto cancels at the post-navigation checkpoint', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  const controller = new AbortController()
  installRpc(async (args) => {
    if (args.method === 'browser.goto') {
      userCloseStaged(lastProvisional())
      return { ok: true, result: {} }
    }
    return okCreate('M')(args)
  })
  const { result, failures } = await runCreate({
    url: 'https://example.com',
    waitForRegistration: true,
    initialNavigationSignal: controller.signal
  })
  expect(result).toBe(false)
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)

it('X then adoption, cleanup tabClose fails: cancel info is recorded and the recovery error surfaces', async () => {
  const failures: WebRuntimeBrowserCreationFailureInfo[] = []
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      userCloseStaged(provisional)
      adoptInto({ provisionalPageId: provisional, remotePageId: 'M' })
      return { ok: true, result: { browserPageId: 'M' } }
    }
    if (args.method === 'browser.tabClose' && args.params.page === 'M') {
      throw Object.assign(new Error('host exploded'), { code: 'runtime_error' })
    }
    return okCreate('M')(args)
  })
  await expect(
    createWebRuntimeSessionBrowserTabOnHost(
      {
        worktreeId: 'wt-1',
        environmentId: 'env-1',
        placementPreference: 'server',
        focusOnCreate: false,
        selectWorktree: false,
        url: 'about:blank',
        onFailure: (info) => failures.push(info)
      },
      'env-1'
    )
  ).rejects.toThrow('could not recover')
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)

it('two concurrent creates: X on one does not cancel the other', async () => {
  const pending = new Map<string, (value: unknown) => void>()
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      return new Promise<unknown>((resolve) => {
        pending.set(provisional, resolve)
      })
    }
    return okCreate('unused')(args)
  })
  const createA = runCreate()
  const createB = runCreate()
  await vi.waitFor(() => {
    expect(pending.size).toBe(2)
  })
  const provisionals = [...pending.keys()]
  const provisionalA = provisionals[0]
  const provisionalB = provisionals[1]
  if (!provisionalA || !provisionalB) {
    throw new Error('expected two pending creates')
  }
  userCloseStaged(provisionalB)
  adoptInto({ provisionalPageId: provisionalB, remotePageId: 'M-B' })
  pending.get(provisionalB)?.({ ok: true, result: { browserPageId: 'M-B' } })
  adoptInto({ provisionalPageId: provisionalA, remotePageId: 'M-A' })
  pending.get(provisionalA)?.({ ok: true, result: { browserPageId: 'M-A' } })
  const [a, b] = await Promise.all([createA, createB])
  expect(a.result).toBe(true)
  expect(a.materialized).toEqual(['M-A'])
  expect(a.failures).toEqual([])
  expect(b.result).toBe(false)
  expect(b.failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages().filter((page) => page === 'M-A')).toEqual([])
  expect(tabClosePages().filter((page) => page === 'M-B')).toEqual(['M-B'])
}, 15000)

it('adopted close: X on the adopted row during initial navigation still cancels', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  const controller = new AbortController()
  installRpc(async (args) => {
    if (args.method === 'browser.goto') {
      adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'M' })
      closeWorkspaceBrowserTab('wt-1', 'ws-M', 'tab-ws-M')
      return { ok: true, result: {} }
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate({
    url: 'https://example.com',
    waitForRegistration: true,
    initialNavigationSignal: controller.signal
  })
  expect(result).toBe(false)
  expect(materialized).toEqual([])
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toContain('M')
}, 15000)

it('adopted close during initial navigation: cleanup tabClose browser_tab_not_found is not a recovery error', async () => {
  setFrameDrawnServerWorkspaces('env-1', new Set(['wt-1']))
  const controller = new AbortController()
  let refreshes = 0
  H.refreshImpl = () => {
    refreshes += 1
    // The refreshed host snapshot no longer lists M, so its row reconciles away.
    removeAdoptedRowForRemote('M')
  }
  installRpc(async (args) => {
    if (args.method === 'browser.goto') {
      adoptInto({ provisionalPageId: lastProvisional(), remotePageId: 'M' })
      closeWorkspaceBrowserTab('wt-1', 'ws-M', 'tab-ws-M')
      return { ok: true, result: {} }
    }
    if (args.method === 'browser.tabClose' && args.params.page === 'M') {
      // The delegated close already retired the adopted page on the host.
      throw Object.assign(new Error('Browser page M was not found'), {
        code: 'browser_tab_not_found'
      })
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate({
    url: 'https://example.com',
    waitForRegistration: true,
    initialNavigationSignal: controller.signal
  })
  expect(result).toBe(false)
  expect(materialized).toEqual([])
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
  expect(refreshes).toBeGreaterThanOrEqual(1)
}, 15000)

it('sleep teardown: staged workspace removed without the funnel cancels the pending create', async () => {
  installRpc(async (args) => {
    if (args.method === 'browser.tabCreate') {
      const provisional = captureProvisional(args)
      const staged = stagedWorkspaceFor(provisional)
      if (!staged) {
        throw new Error('no staged workspace for pending create')
      }
      // shutdownWorktreeBrowsers path: rows removed through the store, no user-close record.
      removeWorkspace(staged)
      return { ok: true, result: { browserPageId: 'M' } }
    }
    return okCreate('M')(args)
  })
  const { result, failures, materialized } = await runCreate()
  expect(result).toBe(false)
  expect(materialized).toEqual([])
  expect(failures).toEqual([{ stage: 'materialize', code: 'closed_before_open' }])
  expect(tabClosePages()).toEqual(['M'])
}, 15000)
