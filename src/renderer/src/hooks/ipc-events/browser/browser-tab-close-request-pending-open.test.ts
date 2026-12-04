import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutChangeFrame } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { RuntimeLayoutStreamStatus } from '@/runtime/workspace-layout/frames/runtime-layout-client'

// Stand-ins, and only these: main's side of two boundaries, the RPC that takes each layout intent
// and the layout stream that delivers its frames; the layout-owner switch, turned on; a test store
// for the app store; and a window with its events, timers, and a preload that records the replies
// main reads. The bridge, the close and create handlers, the pending tabs, and the frame sync are
// production code. Main frees a driven tab's id only on this window's "closed" or "not found"
// (browser-tab-renderer-create.test.ts), so neither may come while the tab could still appear.

type Deferred = { resolve: (value: unknown) => void; reject: (reason: unknown) => void }
type LayoutRpc = { command: { type: string; tabIds?: string[] }; reply: Deferred }
type LayoutStream = {
  onFrame: (frame: WorkspaceLayoutChangeFrame) => void
  onStatus: (status: RuntimeLayoutStreamStatus) => void
  onPosition?: (seq: number) => void
}

const main = vi.hoisted((): { rpcs: LayoutRpc[]; stream: LayoutStream | null } => ({
  rpcs: [],
  stream: null
}))

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string, params?: { command?: unknown }) =>
    new Promise((resolve, reject) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every layout.apply carries its command.
      const command = params?.command as LayoutRpc['command']
      if (method === 'layout.apply') {
        main.rpcs.push({ command, reply: { resolve, reject } })
      }
    })
}))
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', () => ({
  subscribeRuntimeLayout: (
    _target: unknown,
    _filter: unknown,
    onFrame: LayoutStream['onFrame'],
    onStatus: LayoutStream['onStatus'],
    onPosition?: LayoutStream['onPosition']
  ) => {
    main.stream = { onFrame, onStatus, onPosition }
    return { close: () => {} }
  }
}))
vi.mock('@/store/index', async () => {
  const { createTestStore } = await import('@/store/testing/app-store-test-fixture')
  return { useAppStore: createTestStore() }
})

const { useAppStore: store } = await import('@/store/index')
const { openWorkspaceLayoutFrameSync } =
  await import('@/runtime/workspace-layout/frames/workspace-layout-frame-sync')
const { _resetLayoutFramePositionForTests } =
  await import('@/runtime/workspace-layout/frames/layout-frame-position')
const { _resetPendingTabsForTests, beginPendingTab, MAX_OPEN_FACTS, retirePendingWorkspaceTabs } =
  await import('@/runtime/workspace-layout/intents/layout-owner-pending-tabs')
const { registerBrowserRequestIpcBridge } = await import('./browser-request-ipc-bridge')

const WT = 'repo-1::/work/one'
const GROUP = 'group-1'
const URL = 'https://chat.example.com/'
const EPOCH = 'epoch-1'
let opened = 0
let pageId = ''
let seq = 1

type Reply = { requestId: string; error?: string; code?: string }
const listeners = new Map<string, (request: Record<string, unknown>) => void>()
const closeReplies: Reply[] = []
const createReplies: (Reply & { browserPageId?: string })[] = []

/** This window's preload: main's requests reach the bridge, and its replies are what main reads. */
const ui = new Proxy(
  {},
  {
    get: (_target, name: string) => {
      if (name === 'replyTabCreate') {
        return (reply: Reply) => createReplies.push(reply)
      }
      if (name === 'replyTabClose') {
        return (reply: Reply) => closeReplies.push(reply)
      }
      if (name.startsWith('on')) {
        return (listener: (request: Record<string, unknown>) => void) => {
          listeners.set(name, listener)
          return () => listeners.delete(name)
        }
      }
      return undefined
    }
  }
)

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

function fromMain(listener: string, request: Record<string, unknown>): void {
  const deliver = listeners.get(listener)
  expect(deliver, `the bridge listens on ${listener}`).toBeDefined()
  deliver!(request)
}

function layoutRpc(type: string): LayoutRpc {
  const found = main.rpcs.find((rpc) => rpc.command.type === type)
  expect(found, `main was asked to ${type}`).toBeDefined()
  return found!
}

function browserTab(id: string): PublishedTab {
  return {
    id,
    kind: 'browser',
    entityId: id,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    createdAt: 1000,
    customTitle: null,
    color: null
  }
}

function workspace(browserTabIds: string[]): PublishedWorkspaceLayout {
  return {
    worktreeId: WT,
    groups: [{ id: GROUP, tabIds: browserTabIds }],
    groupLayout: { type: 'leaf', groupId: GROUP },
    tabs: browserTabIds.map(browserTab),
    editorFiles: [],
    browserTabs: browserTabIds.map((id) => ({
      id,
      label: URL,
      sessionProfileId: null,
      sessionPartition: null,
      pageIds: [id],
      createdAt: 1000
    }))
  }
}

/** Main's frame: the workspace as main holds it, at the next position of its stream. */
function sendFrame(browserTabIds: string[], epoch = EPOCH): number {
  seq += 1
  main.stream!.onFrame({
    type: 'snapshot',
    epoch,
    seq,
    workspaces: [{ key: WT, layout: workspace(browserTabIds) }]
  })
  main.stream!.onPosition?.(seq)
  return seq
}

/** Main asks this window to open an agent's tab; the layout intent it sends main is returned. */
async function open(requestId = 'create-1'): Promise<LayoutRpc> {
  const sent = main.rpcs.length
  fromMain('onRequestTabCreate', {
    requestId,
    url: URL,
    worktreeId: WT,
    browserPageId: pageId,
    activate: false
  })
  await settle()
  const rpc = main.rpcs[sent]
  expect(rpc?.command).toMatchObject({ type: 'openBrowserTab', tabId: pageId, pageId })
  return rpc!
}

/** Main gave up waiting on the open and asks this window to close the tab. */
async function cancel(): Promise<void> {
  fromMain('onRequestTabClose', { requestId: 'cancel-1', tabId: pageId, cancelsOpen: true })
  await settle()
}

/** Main opens an agent's tab and cancels it before the open settles. */
async function openThenCancel(): Promise<LayoutRpc> {
  const rpc = await open()
  await cancel()
  // "Not found" now would free the page's mark while main can still draw the tab.
  expect(closeReplies).toEqual([])
  return rpc
}

const isDrawn = (): boolean =>
  (store.getState().browserTabsByWorktree[WT] ?? []).some((tab) => tab.id === pageId) ||
  pageId in store.getState().browserPagesByWorkspace

/** The close answer when main may still hold the tab: an error, never "not found". */
function expectUnconfirmedAnswer(): void {
  expect(closeReplies).toEqual([{ requestId: 'cancel-1', error: 'browser_tab_close_unconfirmed' }])
}

function expectNotFoundAnswer(): void {
  expect(closeReplies).toEqual([
    expect.objectContaining({ requestId: 'cancel-1', code: 'browser_tab_not_found' })
  ])
}

describe("cancelling a runtime tab main's layout opens", () => {
  const unsubs: (() => void)[] = []
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null

  beforeEach(async () => {
    _resetLayoutFramePositionForTests()
    store.setState(store.getInitialState(), true)
    // A window: its events and timers, and the preload's api.
    vi.stubGlobal(
      'window',
      Object.assign(new EventTarget(), {
        api: { ui, browser: {} },
        setTimeout: (run: () => void, ms?: number) => setTimeout(run, ms),
        clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer)
      })
    )
    registerBrowserRequestIpcBridge(unsubs)
    pageId = `agent-page-${++opened}`
    seq = 1
    store.setState({ groupsByWorktree: { [WT]: [] } })
    sync = openWorkspaceLayoutFrameSync(store)
    sync.start()
    sendFrame([])
    await settle()
  })

  afterEach(async () => {
    for (const rpc of main.rpcs) {
      rpc.reply.reject(new Error('test_cleanup'))
    }
    await settle()
    main.rpcs.length = 0
    sync?.close()
    sync = null
    unsubs.splice(0).forEach((unsub) => unsub())
    closeReplies.length = 0
    createReplies.length = 0
    _resetPendingTabsForTests()
    _resetLayoutFramePositionForTests()
    vi.unstubAllGlobals()
  })

  it('closes the tab main draws through main, answering once its frame dropped it', async () => {
    const open = await openThenCancel()
    open.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: sendFrame([pageId]) })
    await settle()
    expect(isDrawn()).toBe(true)

    // The drawn tab is closed through main, and the answer waits for main's frame without it.
    const close = layoutRpc('closeTabs')
    expect(close.command.tabIds).toEqual([pageId])
    expect(closeReplies).toEqual([])
    close.reply.resolve({ ok: true, result: {}, frameSeq: sendFrame([]) })
    await settle()
    expect(isDrawn()).toBe(false)
    expect(closeReplies).toEqual([{ requestId: 'cancel-1' }])
  })

  it('answers not found once main refused the open, as no tab can appear', async () => {
    const open = await openThenCancel()
    open.reply.resolve({ ok: false, code: 'group_not_found' })
    await settle()
    expect(closeReplies).toEqual([
      expect.objectContaining({ requestId: 'cancel-1', code: 'browser_tab_not_found' })
    ])
    expect(createReplies).toEqual([{ requestId: 'create-1', error: 'browser_tab_not_found' }])
    expect(main.rpcs.map((rpc) => rpc.command.type)).toEqual(['openBrowserTab'])
  })

  it('never answers not found when the stream ends before the open’s frame', async () => {
    const open = await openThenCancel()
    // Main took the open; its frame is still to come when the stream is lost.
    open.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: seq + 1 })
    await settle()
    expect(closeReplies).toEqual([])
    main.stream!.onStatus({ state: 'lost' })
    await settle()
    expect(isDrawn()).toBe(false)
    expectUnconfirmedAnswer()
    // Main took the open, so the create answers with the page: main keeps its mark while it lasts.
    expect(createReplies).toEqual([{ requestId: 'create-1', browserPageId: pageId }])
  })

  it('never answers not found when main restarts before the open’s frame', async () => {
    const open = await openThenCancel()
    open.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: seq + 1 })
    await settle()
    expect(closeReplies).toEqual([])
    // A restarted main's stream counts anew, so the frame the reply named never comes.
    sendFrame([], 'epoch-2')
    await settle()
    expectUnconfirmedAnswer()
  })

  it('never answers not found when the call to main fails, as main may have applied it', async () => {
    const open = await openThenCancel()
    open.reply.reject(new Error('connection reset'))
    await settle()
    expect(main.rpcs.map((rpc) => rpc.command.type)).toEqual(['openBrowserTab'])
    expectUnconfirmedAnswer()
    // Nor is the create answered as refused, which would free the page's mark too.
    expect(createReplies).toEqual([
      { requestId: 'create-1', error: 'browser_tab_create_unconfirmed' }
    ])
  })

  describe('when the open settled before the cancel came', () => {
    it('closes the tab main drew through main', async () => {
      const rpc = await open()
      rpc.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: sendFrame([pageId]) })
      await settle()
      expect(isDrawn()).toBe(true)
      await cancel()
      const close = layoutRpc('closeTabs')
      expect(close.command.tabIds).toEqual([pageId])
      expect(closeReplies).toEqual([])
      close.reply.resolve({ ok: true, result: {}, frameSeq: sendFrame([]) })
      await settle()
      expect(isDrawn()).toBe(false)
      expect(closeReplies).toEqual([{ requestId: 'cancel-1' }])
    })

    it('answers not found after main refused the open', async () => {
      const rpc = await open()
      rpc.reply.resolve({ ok: false, code: 'group_not_found' })
      await settle()
      await cancel()
      expectNotFoundAnswer()
      expect(main.rpcs.map((entry) => entry.command.type)).toEqual(['openBrowserTab'])
    })

    it('never answers not found after this window retired the open with its workspace', async () => {
      await open()
      // A listing refresh or a stale host's purge retires it too, while main may still hold it.
      retirePendingWorkspaceTabs(new Set([WT]), new Set())
      await settle()
      expect(createReplies).toEqual([
        { requestId: 'create-1', error: 'browser_tab_create_unconfirmed' }
      ])
      await cancel()
      expectUnconfirmedAnswer()
    })

    it('never answers not found after the stream ended before the open’s frame', async () => {
      const rpc = await open()
      rpc.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: seq + 1 })
      await settle()
      main.stream!.onStatus({ state: 'lost' })
      await settle()
      expect(createReplies).toEqual([{ requestId: 'create-1', browserPageId: pageId }])
      await cancel()
      expect(isDrawn()).toBe(false)
      expectUnconfirmedAnswer()
    })

    it('never answers not found after main restarted before the open’s frame', async () => {
      const rpc = await open()
      rpc.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: seq + 1 })
      await settle()
      sendFrame([], 'epoch-2')
      await settle()
      await cancel()
      expectUnconfirmedAnswer()
    })

    it('never answers not found after the call to main failed', async () => {
      const rpc = await open()
      rpc.reply.reject(new Error('connection reset'))
      await settle()
      expect(createReplies).toEqual([
        { requestId: 'create-1', error: 'browser_tab_create_unconfirmed' }
      ])
      await cancel()
      expectUnconfirmedAnswer()
    })

    it('takes main’s refusal once: a repeated cancel cannot be sure', async () => {
      const rpc = await open()
      rpc.reply.resolve({ ok: false, code: 'group_not_found' })
      await settle()
      await cancel()
      expectNotFoundAnswer()
      closeReplies.length = 0
      await cancel()
      expectUnconfirmedAnswer()
    })
  })

  describe('when a second open under the same page id is refused', () => {
    /** Main took the first open, but its frame has not come; a second open asks for the same id. */
    async function heldThenReopened(): Promise<LayoutRpc> {
      const first = await open()
      first.reply.resolve({ ok: true, result: { tabId: pageId }, frameSeq: seq + 1 })
      await settle()
      return open('create-2')
    }

    it.each(['tab_exists', 'page_exists'])(
      'never answers the first open’s cancel not found when main says the id is taken (%s)',
      async (code) => {
        const second = await heldThenReopened()
        second.reply.resolve({ ok: false, code })
        await settle()
        // The id is taken, so main may show a tab under it: the create cannot say none opened.
        expect(createReplies).toContainEqual({
          requestId: 'create-2',
          error: 'browser_tab_create_unconfirmed'
        })
        await cancel()
        expect(isDrawn()).toBe(false)
        expectUnconfirmedAnswer()
      }
    )

    it('never answers not found when the second open replaced the first before main answered it', async () => {
      const second = await heldThenReopened()
      // A refusal that alone would show the id free: the first open may still be applied.
      second.reply.resolve({ ok: false, code: 'workspace_not_found' })
      await settle()
      // Nor can the second create say no tab opened: main keeps the page's mark.
      expect(createReplies).toContainEqual({
        requestId: 'create-2',
        error: 'browser_tab_create_unconfirmed'
      })
      await cancel()
      expectUnconfirmedAnswer()
    })
  })

  describe('once this window had to forget an id main may hold', () => {
    /** Main said the page id is taken; then enough other opens settled to crowd that fact out. */
    async function heldThenForgotten(): Promise<void> {
      const first = await open()
      first.reply.resolve({ ok: false, code: 'tab_exists' })
      await settle()
      for (let i = 0; i < MAX_OPEN_FACTS; i++) {
        beginPendingTab(`other-tab-${i}`, WT, `other-tab-${i}`, { kind: 'open' })(`other-tab-${i}`)
      }
    }

    it('never answers not found after a later open of the id is refused', async () => {
      await heldThenForgotten()
      const second = await open('create-2')
      second.reply.resolve({ ok: false, code: 'workspace_not_found' })
      await settle()
      expect(createReplies).toContainEqual({
        requestId: 'create-2',
        error: 'browser_tab_create_unconfirmed'
      })
      await cancel()
      expectUnconfirmedAnswer()
    })

    it('never answers not found after the workspace under a later open of the id is deleted', async () => {
      await heldThenForgotten()
      await open('create-2')
      retirePendingWorkspaceTabs(new Set([WT]), new Set())
      await settle()
      expect(createReplies).toContainEqual({
        requestId: 'create-2',
        error: 'browser_tab_create_unconfirmed'
      })
      await cancel()
      expectUnconfirmedAnswer()
    })
  })
})
