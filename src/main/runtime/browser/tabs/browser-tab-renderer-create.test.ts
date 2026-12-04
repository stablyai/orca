import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearBrowserPageDrives,
  expectBrowserPageDrive,
  forgetExpectedBrowserPageDrive,
  MAX_EXPECTED_BROWSER_PAGES,
  takeBrowserPageDrive
} from '../../../browser/guest-lifecycle/prompts/browser-page-drive-expectations'
import { BROWSER_TAB_CREATE_UNCONFIRMED } from '../../../../shared/browser/workspaces/browser-tab-create-request'
import { createDrivenBrowserTabInRenderer } from './browser-tab-renderer-create'

type RendererRequest = {
  channel: string
  payload: { browserPageId?: string; tabId?: string | null; cancelsOpen?: boolean }
  timeoutMessage: string
}

type FakeRenderer = {
  live: boolean
  pages: Set<string>
  // What it does with the next tab it is asked to open, and whether it answers a close.
  create: 'open' | 'refuse' | 'unconfirmed' | 'open-unanswered' | 'drop' | 'gone' | 'pending'
  answersClose: boolean
  // The close requests it received, as sent.
  closes: RendererRequest['payload'][]
  // The create requests it received, and the answer to the one it holds ('pending').
  creates: RendererRequest['payload'][]
  answerCreate: ((pageId: string) => void) | null
}

/**
 * The renderer that owns the tab model, modelled as opening or dropping a tab at once: its close
 * answer always reflects every open before it. A layout-owned open still pending when the close
 * arrives is covered against the real renderer in browser-tab-close-request-pending-open.test.ts.
 */
const renderer = vi.hoisted(() => {
  const state: FakeRenderer = {
    live: true,
    pages: new Set(),
    create: 'open',
    answersClose: true,
    closes: [],
    creates: [],
    answerCreate: null
  }
  return state
})

async function handle(request: RendererRequest): Promise<unknown> {
  const timedOut = (): Error => new Error(request.timeoutMessage)
  if (request.channel === 'browser:requestTabClose') {
    const pageId = request.payload.tabId ?? ''
    renderer.closes.push(request.payload)
    if (!renderer.answersClose) {
      throw timedOut()
    }
    if (!renderer.pages.delete(pageId)) {
      return {
        requestId: 'r',
        code: 'browser_tab_not_found',
        error: `Browser tab ${pageId} not found`
      }
    }
    return { requestId: 'r' }
  }
  const pageId = request.payload.browserPageId ?? 'unnamed'
  renderer.creates.push(request.payload)
  switch (renderer.create) {
    case 'pending':
      return new Promise((resolve) => {
        renderer.answerCreate = (opened) => {
          renderer.pages.add(opened)
          resolve({ requestId: 'r', browserPageId: opened })
        }
      })
    case 'open':
      renderer.pages.add(pageId)
      return { requestId: 'r', browserPageId: pageId }
    case 'refuse':
      return { requestId: 'r', error: 'No active worktree' }
    case 'unconfirmed':
      return { requestId: 'r', error: BROWSER_TAB_CREATE_UNCONFIRMED }
    case 'open-unanswered':
      renderer.pages.add(pageId)
      throw timedOut()
    case 'drop':
      throw timedOut()
    case 'gone':
      throw new Error('renderer_unavailable')
  }
}

vi.mock('../../construction/runtime-desktop-surface', () => ({
  getRuntimeDesktopSurface: () => ({
    hasLiveRenderer: () => renderer.live,
    requestRenderer: (_window: number, request: RendererRequest) => handle(request),
    rendererIdOfWindow: () => null
  })
}))
vi.mock('../../rpc/callers/active-call', () => ({
  captureActiveRpcCall: () => (run: () => void) => run()
}))
// Pages this window already shows, as main's browser manager registered them.
const openPages = vi.hoisted(() => new Set<string>())
vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getGuestWebContentsId: (pageId: string) => (openPages.has(pageId) ? 7 : null),
    getWorkspaceIdForPage: () => null
  }
}))
vi.mock('../../../browser/guest-lifecycle/browser-page-memory', () => ({
  retainBrowserMemoryPageForAgent: () => {}
}))

const AGENT = { agentOpened: true, cdpProxy: false }
const host = { getAuthoritativeWindowId: () => 1 }
const open = (pageId?: string) =>
  createDrivenBrowserTabInRenderer(
    host,
    'https://chat.example.com/',
    'wt',
    undefined,
    undefined,
    false,
    pageId
  )

/** Ids held for tabs still opening, read through the cap itself. */
function openingSlotsInUse(): number {
  const probes: string[] = []
  for (let id = expectBrowserPageDrive(AGENT); id !== null; id = expectBrowserPageDrive(AGENT)) {
    probes.push(id)
  }
  probes.forEach(forgetExpectedBrowserPageDrive)
  return MAX_EXPECTED_BROWSER_PAGES - probes.length
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('a runtime-created tab', () => {
  afterEach(() => {
    Object.assign(renderer, { live: true, create: 'open', answersClose: true })
    renderer.pages.clear()
    renderer.closes.length = 0
    openPages.clear()
    renderer.creates.length = 0
    renderer.answerCreate = null
    clearBrowserPageDrives()
  })

  it('registers marked under the id it opened with, however many open without registering', async () => {
    for (let i = 0; i < MAX_EXPECTED_BROWSER_PAGES + 10; i++) {
      await open()
    }
    const { browserPageId } = await open('agent-page')
    expect(browserPageId).toBe('agent-page')
    expect(openingSlotsInUse()).toBe(0)
    // Its guest registering, however late, starts marked.
    expect(takeBrowserPageDrive('agent-page')).toEqual(AGENT)
  })

  it('frees its id when refused or when no window is open to ask', async () => {
    renderer.create = 'refuse'
    for (let i = 0; i <= MAX_EXPECTED_BROWSER_PAGES; i++) {
      await expect(open()).rejects.toThrow('No active worktree')
    }
    renderer.live = false
    await expect(open('no-window')).rejects.toThrow('renderer_unavailable')
    expect(openingSlotsInUse()).toBe(0)
    expect(takeBrowserPageDrive('no-window')).toBeNull()
  })

  it('closes a tab that opened after its request timed out before freeing its id', async () => {
    renderer.create = 'open-unanswered'
    await expect(open('late')).rejects.toThrow('timed out')
    await settle()
    expect(renderer.pages.has('late')).toBe(false)
    // Marked as a cancel: with main owning the layout, the renderer answers it "not found" only
    // once main refused the open.
    expect(renderer.closes).toEqual([expect.objectContaining({ tabId: 'late', cancelsOpen: true })])
    renderer.create = 'drop'
    await expect(open('never')).rejects.toThrow('timed out')
    await settle()
    expect(openingSlotsInUse()).toBe(0)
  })

  it('keeps the id held while nothing confirms the tab will never open', async () => {
    renderer.create = 'open-unanswered'
    renderer.answersClose = false
    await expect(open('unconfirmed')).rejects.toThrow('timed out')
    renderer.create = 'gone'
    await expect(open('renderer-gone')).rejects.toThrow('renderer_unavailable')
    // The renderer's call to main's layout failed, so main may still have opened the tab.
    renderer.create = 'unconfirmed'
    await expect(open('open-unknown')).rejects.toThrow(BROWSER_TAB_CREATE_UNCONFIRMED)
    await settle()
    expect(openingSlotsInUse()).toBe(3)
    // A guest that registers under any of these ids later starts marked.
    expect(takeBrowserPageDrive('unconfirmed')).toEqual(AGENT)
    expect(takeBrowserPageDrive('renderer-gone')).toEqual(AGENT)
    expect(takeBrowserPageDrive('open-unknown')).toEqual(AGENT)
  })

  it('is refused before the renderer opens anything when too many are still opening', async () => {
    for (let i = 0; i < MAX_EXPECTED_BROWSER_PAGES; i++) {
      expectBrowserPageDrive(AGENT)
    }
    await expect(open('one-too-many')).rejects.toThrow('Too many browser tabs')
    expect(renderer.pages.has('one-too-many')).toBe(false)
  })

  it('refuses a second create under an id still opening, so neither can free the other’s mark', async () => {
    renderer.create = 'pending'
    const first = open('shared')
    await settle()
    // Refused or cancelled, a second create would free the id while the first's tab may open.
    renderer.create = 'refuse'
    await expect(open('shared')).rejects.toThrow('still opening under this page id')
    expect(renderer.creates.map((create) => create.browserPageId)).toEqual(['shared'])
    renderer.answerCreate!('shared')
    await expect(first).resolves.toEqual({ browserPageId: 'shared' })
    expect(takeBrowserPageDrive('shared')).toEqual(AGENT)
  })

  it('refuses an id a page already open holds, so a timed-out create never closes that page', async () => {
    openPages.add('open-page')
    renderer.create = 'drop'
    await expect(open('open-page')).rejects.toThrow('Browser page open-page already exists')
    await settle()
    expect(renderer.creates).toEqual([])
    expect(renderer.closes).toEqual([])
    expect(openingSlotsInUse()).toBe(0)
    // A fresh id opens as before.
    renderer.create = 'open'
    await expect(open('fresh-page')).resolves.toEqual({ browserPageId: 'fresh-page' })
  })
})
