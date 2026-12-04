// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Toaster, toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserOpenOutcome } from '@/lib/browser/navigation/browser-link-destination'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
import type { OpenWorkspaceBrowserTabRequest } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { useAppStore } from '@/store'
import { NativeChatMarkdownImageOwnerContext } from '../../media/images/native-chat-markdown-image-owner'
import { NativeChatMarkdownImage } from '../../media/images/NativeChatMarkdownImage'
import type { BrowserPage } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'

// The store's own tab opener runs; only the tab creation behind it reports a chosen outcome.
const host = vi.hoisted(
  (): {
    owner: HttpLinkSourceOwner
    outcome: BrowserOpenOutcome
    requests: OpenWorkspaceBrowserTabRequest[]
  } => ({ owner: { kind: 'local' }, outcome: { status: 'unsupported' }, requests: [] })
)
const reveal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/browser/workspace/workspace-browser-tab-open', () => ({
  openWorkspaceBrowserTab: async () => null,
  openWorkspaceBrowserTabForLink: async (request: OpenWorkspaceBrowserTabRequest) => {
    host.requests.push(request)
    return host.outcome
  }
}))
vi.mock('@/lib/browser/navigation/background-link-page-reveal', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revealBackgroundLinkPage: reveal
}))
vi.mock('./native-chat-http-link-source-owner', () => ({
  resolveNativeChatHttpLinkSourceOwner: () => host.owner
}))

const { nativeChatLinkActions } = await import('./native-chat-link-target-actions')

const URL = 'https://github.com/acme/app/pull/7'
const BOT_CONTEXT: NativeChatFileLinkContext = {
  worktreeId: 'folder:bot',
  worktreePath: '/bots/chief',
  runtimeEnvironmentId: null
}
const POPOVER_CONTEXT: NativeChatFileLinkContext = {
  ...BOT_CONTEXT,
  openWebLinksInBackground: true
}
const OPENED_PAGE = {
  worktreeId: 'folder:bot',
  workspaceId: 'bw-1',
  pageId: 'page-1',
  executionHostId: LOCAL_EXECUTION_HOST_ID
}
const PAGE: BrowserPage = {
  id: 'page-1',
  workspaceId: 'bw-1',
  worktreeId: 'folder:bot',
  url: URL,
  title: 'PR #7',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1
}
const BROWSER_TAB: Tab = {
  id: 'tab-1',
  entityId: 'bw-1',
  groupId: 'group-1',
  worktreeId: 'folder:bot',
  executionHostId: LOCAL_EXECUTION_HOST_ID,
  contentType: 'browser',
  label: 'PR #7',
  customLabel: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}
const NO_PAGE_OUTCOMES: readonly ('refused' | 'unsupported' | 'superseded')[] = [
  'refused',
  'unsupported',
  'superseded'
]
const openUrl = vi.fn(async (_url: string) => {})

function opened(pageId: string): BrowserOpenOutcome {
  return {
    status: 'opened',
    result: {
      worktreeId: 'folder:bot',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      browserWorkspaceId: 'bw-1',
      browserPageId: pageId,
      unifiedTabId: 'tab-1',
      groupId: 'group-1'
    }
  }
}

beforeEach(() => {
  host.owner = { kind: 'local' }
  host.outcome = opened('page-1')
  host.requests = []
  reveal.mockClear()
  openUrl.mockClear()
  Object.assign(window, { api: { ...window.api, shell: { ...window.api?.shell, openUrl } } })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  useAppStore.setState({
    settings: createGlobalSettingsFixture({
      openLinksInApp: true,
      openLinksInAppInBackground: false,
      terminalLinkClickBehavior: 'actions'
    }),
    browserPagesByWorkspace: { 'bw-1': [PAGE] },
    unifiedTabsByWorktree: { 'folder:bot': [BROWSER_TAB] }
  })
  render(<Toaster />)
})

afterEach(async () => {
  // Sonner unmounts a closing toast on a timer, and dismissing it again restarts one; let a
  // closing toast go first, then dismiss the rest, so no timer outlives the environment.
  await waitFor(() =>
    expect(document.querySelector('[data-sonner-toast][data-removed="true"]')).toBeNull()
  )
  act(() => {
    toast.dismiss()
  })
  await waitFor(() => expect(document.querySelector('[data-sonner-toast]')).toBeNull())
  cleanup()
  vi.unstubAllGlobals()
})

function run(context: NativeChatFileLinkContext, row: 'primary' | 'alternate' = 'primary'): void {
  const actions = nativeChatLinkActions(URL, context)
  void (row === 'primary' ? actions?.primary.run() : actions?.alternate?.run())
}

/** Waits until the open reached the tab creation and the router heard back from it. */
async function settle(count = 1): Promise<void> {
  await waitFor(() => expect(host.requests).toHaveLength(count))
  // The router reports back after the opener's promise; the toast follows a lazy module load.
  await act(async () => {
    await import('@/lib/browser/navigation/background-link-page-reveal')
  })
}

describe('the background open toast', () => {
  it('confirms an open that produced a page once, and Show brings that exact page forward', async () => {
    run(POPOVER_CONTEXT)
    run(POPOVER_CONTEXT)
    await settle(2)

    expect(host.requests[0]).toMatchObject({ focusOnCreate: false, selectWorktree: false })
    await waitFor(() => expect(screen.getAllByText('Opened in background')).toHaveLength(1))
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(reveal).toHaveBeenCalledWith(OPENED_PAGE))
  })

  it.each(NO_PAGE_OUTCOMES)('a %s open does not claim it opened', async (status) => {
    host.outcome = { status }
    run(POPOVER_CONTEXT)
    await settle()

    expect(screen.queryByText('Opened in background')).toBeNull()
  })

  it('an open without a page leaves the earlier confirmation on its own page', async () => {
    run(POPOVER_CONTEXT)
    await settle()
    await screen.findByText('Opened in background')

    host.outcome = { status: 'superseded' }
    run(POPOVER_CONTEXT)
    await settle(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))

    await waitFor(() => expect(reveal).toHaveBeenCalledWith(OPENED_PAGE))
  })

  it('a reported page that is already gone is not confirmed', async () => {
    host.outcome = opened('page-gone')
    run(POPOVER_CONTEXT)
    await settle()

    expect(screen.queryByText('Opened in background')).toBeNull()
  })

  it('stays quiet when the link goes to the system browser', async () => {
    run(POPOVER_CONTEXT, 'alternate')
    await waitFor(() => expect(openUrl).toHaveBeenCalledWith(URL))
    await act(async () => {
      await import('@/lib/browser/navigation/background-link-page-reveal')
    })

    expect(host.requests).toHaveLength(0)
    expect(screen.queryByText('Opened in background')).toBeNull()
  })

  it('stays quiet for a link that opens in front', async () => {
    run(BOT_CONTEXT)
    await settle()

    expect(host.requests[0]).not.toHaveProperty('focusOnCreate')
    expect(screen.queryByText('Opened in background')).toBeNull()
  })
})

it("an image preview's Link actions open in the background and confirm it", async () => {
  render(
    <NativeChatMarkdownImageOwnerContext
      value={{
        fileLinkContext: POPOVER_CONTEXT,
        runtimeContext: {
          target: { kind: 'local' },
          worktreeId: BOT_CONTEXT.worktreeId,
          worktreePath: BOT_CONTEXT.worktreePath
        },
        isVisible: true
      }}
    >
      <NativeChatMarkdownImage src="https://example.invalid/shot.png" alt="shot" />
    </NativeChatMarkdownImageOwnerContext>
  )

  fireEvent.click(screen.getByRole('button', { name: 'View image: shot' }))
  const menu = await screen.findByRole('button', { name: 'Link actions' })
  fireEvent.pointerDown(menu, { button: 0, pointerType: 'mouse' })
  fireEvent.click(await screen.findByRole('menuitem', { name: /Orca Browser/ }))
  await settle()

  expect(host.requests[0]).toMatchObject({
    workspaceId: 'folder:bot',
    url: 'https://example.invalid/shot.png',
    focusOnCreate: false,
    selectWorktree: false
  })
  await screen.findByText('Opened in background')
})
