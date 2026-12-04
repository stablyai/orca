import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearExpectedBrowserPageDrives,
  expectBrowserPageDrive,
  MAX_EXPECTED_BROWSER_PAGES,
  takeExpectedBrowserPageDrive
} from '../../../browser/guest-lifecycle/prompts/browser-page-drive-expectations'
import { createDrivenBrowserTabInRenderer } from './browser-tab-renderer-create'

const { requestRenderer } = vi.hoisted(() => ({ requestRenderer: vi.fn() }))

vi.mock('../../construction/runtime-desktop-surface', () => ({
  getRuntimeDesktopSurface: () => ({ requestRenderer, rendererIdOfWindow: () => null })
}))
vi.mock('../../rpc/callers/active-call', () => ({
  captureActiveRpcCall: () => (run: () => void) => run()
}))
vi.mock('../../../browser/guest-lifecycle/browser-page-memory', () => ({
  retainBrowserMemoryPageForAgent: vi.fn()
}))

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
const requestedPageId = (): string => requestRenderer.mock.calls.at(-1)?.[1].payload.browserPageId

describe('a runtime-created tab', () => {
  afterEach(() => {
    requestRenderer.mockReset()
    clearExpectedBrowserPageDrives()
  })

  it('opens under the id its mark waits on, kept if the renderer may still open it', async () => {
    requestRenderer.mockImplementation(async (_window, { payload }) => ({
      requestId: 'r',
      browserPageId: payload.browserPageId
    }))
    const { browserPageId } = await open('agent-page')
    expect(browserPageId).toBe('agent-page')
    expect(takeExpectedBrowserPageDrive('agent-page')).toEqual({
      agentOpened: true,
      cdpProxy: false
    })

    requestRenderer.mockRejectedValue(new Error('Tab creation timed out'))
    await expect(open()).rejects.toThrow('timed out')
    expect(takeExpectedBrowserPageDrive(requestedPageId())).not.toBeNull()
  })

  it('frees the mark when the renderer refuses, so refusals never fill the table', async () => {
    requestRenderer.mockResolvedValue({ requestId: 'r', error: 'No active worktree' })
    for (let i = 0; i <= MAX_EXPECTED_BROWSER_PAGES; i++) {
      await expect(open()).rejects.toThrow('No active worktree')
    }
    expect(takeExpectedBrowserPageDrive(requestedPageId())).toBeNull()
    expect(expectBrowserPageDrive({ agentOpened: true, cdpProxy: false })).not.toBeNull()
  })

  it('is refused before the renderer hears of it when too many are still opening', async () => {
    for (let i = 0; i < MAX_EXPECTED_BROWSER_PAGES; i++) {
      expectBrowserPageDrive({ agentOpened: true, cdpProxy: false })
    }
    await expect(open()).rejects.toThrow('Too many browser tabs')
    expect(requestRenderer).not.toHaveBeenCalled()
  })
})
