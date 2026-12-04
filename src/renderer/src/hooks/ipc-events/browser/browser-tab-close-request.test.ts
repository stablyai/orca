import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Main's layout answers each command later, through the frame it draws; it and the preload are
// the only stand-ins. Main frees a driven tab's id only on this window's "closed" or "not found"
// (browser-tab-renderer-create.test.ts), so neither may come while the tab can still appear.
const layout = vi.hoisted(() => {
  type Handlers = {
    apply?: (result: { tabId?: string }) => void
    refused?: (code: string) => void
  }
  const asks: { command: { type: string; tabIds?: string[] }; handlers: Handlers }[] = []
  return { asks }
})

vi.mock('../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
vi.mock('@/runtime/workspace-layout/commands/layout-apply-send', () => ({
  sendLayoutApply: (
    _state: unknown,
    _worktreeId: string,
    command: (typeof layout.asks)[number]['command'],
    handlers: (typeof layout.asks)[number]['handlers']
  ) => {
    layout.asks.push({ command, handlers })
    return true
  }
}))

const { useAppStore } = await import('@/store/index')
const { _resetPendingTabsForTests } =
  await import('@/runtime/workspace-layout/intents/layout-owner-pending-tabs')
const { registerBrowserRequestIpcBridge } = await import('./browser-request-ipc-bridge')

const WT = 'repo-1::/work/one'
let opened = 0
let pageId = ''

type Reply = { requestId: string; error?: string; code?: string }
const listeners = new Map<string, (request: Record<string, unknown>) => void>()
const closeReplies: Reply[] = []

/** This window's preload: main's requests reach the bridge, and its replies are what main reads. */
const ui = new Proxy(
  {},
  {
    get: (_target, name: string) => {
      if (name === 'replyTabCreate') {
        return () => {}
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

function fromMain(listener: string, request: Record<string, unknown>): void {
  const deliver = listeners.get(listener)
  expect(deliver, `the bridge listens on ${listener}`).toBeDefined()
  deliver!(request)
}

function layoutAsk(type: string): (typeof layout.asks)[number] {
  const found = layout.asks.find((entry) => entry.command.type === type)
  expect(found, `main's layout was asked to ${type}`).toBeDefined()
  return found!
}

/** Main opens an agent's tab, gives up waiting on it, and asks this window to close it. */
function openThenCancel(): void {
  fromMain('onRequestTabCreate', {
    requestId: 'create-1',
    url: 'https://chat.example.com/',
    worktreeId: WT,
    browserPageId: pageId,
    activate: false
  })
  expect(layoutAsk('openBrowserTab').command).toMatchObject({ tabId: pageId })
  fromMain('onRequestTabClose', { requestId: 'cancel-1', tabId: pageId })
}

/** Main's late frame draws the tab and its page, then answers the open. */
function drawOpenedTab(): void {
  const page = {
    id: pageId,
    workspaceId: pageId,
    worktreeId: WT,
    url: 'https://chat.example.com/',
    title: 'Chat',
    loading: true,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0,
    browserRuntimeEnvironmentId: null
  }
  useAppStore.setState((s) => ({
    browserTabsByWorktree: {
      ...s.browserTabsByWorktree,
      [WT]: [
        ...(s.browserTabsByWorktree[WT] ?? []),
        {
          id: pageId,
          worktreeId: WT,
          activePageId: pageId,
          pageIds: [pageId],
          url: page.url,
          title: page.title,
          loading: true,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 0
        }
      ]
    },
    browserPagesByWorkspace: { ...s.browserPagesByWorkspace, [pageId]: [page] },
    unifiedTabsByWorktree: {
      ...s.unifiedTabsByWorktree,
      [WT]: [
        ...(s.unifiedTabsByWorktree[WT] ?? []),
        {
          id: pageId,
          entityId: pageId,
          groupId: 'group-1',
          worktreeId: WT,
          contentType: 'browser',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  }))
  layoutAsk('openBrowserTab').handlers.apply?.({ tabId: pageId })
}

describe("cancelling a runtime tab main's layout is still opening", () => {
  const unsubs: (() => void)[] = []

  beforeEach(() => {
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
    useAppStore.setState({
      groupsByWorktree: {
        [WT]: [{ id: 'group-1', worktreeId: WT, activeTabId: null, tabOrder: [] }]
      },
      activeGroupIdByWorktree: { [WT]: 'group-1' }
    })
  })

  afterEach(() => {
    unsubs.splice(0).forEach((unsub) => unsub())
    layout.asks.length = 0
    closeReplies.length = 0
    _resetPendingTabsForTests()
    vi.unstubAllGlobals()
  })

  it('closes the tab its late frame draws, answering only once main dropped it', () => {
    openThenCancel()
    // "Not found" now would free the page's mark while main can still draw the tab.
    expect(closeReplies).toEqual([])

    drawOpenedTab()
    // The page exists now, and a guest registering for it still starts marked.
    const close = layoutAsk('closeTabs')
    expect(close.command.tabIds).toEqual([pageId])
    expect(closeReplies).toEqual([])
    close.handlers.apply?.({})
    expect(closeReplies).toEqual([{ requestId: 'cancel-1' }])
  })

  it('answers not found only once main refused the open, as no tab can appear', () => {
    openThenCancel()
    expect(closeReplies).toEqual([])

    layoutAsk('openBrowserTab').handlers.refused?.('refused')
    expect(closeReplies).toEqual([
      expect.objectContaining({ requestId: 'cancel-1', code: 'browser_tab_not_found' })
    ])
    expect(layout.asks.map((entry) => entry.command.type)).toEqual(['openBrowserTab'])
  })
})
