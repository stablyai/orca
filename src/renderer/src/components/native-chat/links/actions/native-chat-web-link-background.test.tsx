// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Toaster, toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { WorkspaceHttpLinkBrowserOpener } from '@/lib/browser/navigation/http-link-destinations'
import {
  registerHttpLinkStoreAccessor,
  registerWorkspaceHttpLinkBrowserOpener,
  type HttpLinkSourceOwner,
  type HttpLinkStoreState
} from '@/lib/browser/navigation/http-link-routing'
import { useAppStore } from '@/store'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'

// Owner resolution is not under test here; revealing a page is the store's job, checked by its target.
const store = vi.hoisted((): { owner: HttpLinkSourceOwner } => ({ owner: { kind: 'local' } }))
const reveal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/browser/navigation/background-link-page-reveal', () => ({
  revealBackgroundLinkPage: reveal
}))
vi.mock('./native-chat-http-link-source-owner', () => ({
  resolveNativeChatHttpLinkSourceOwner: () => store.owner
}))
vi.mock('@/lib/browser/workspace/workspace-browser-route-eligibility', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  canOpenRemoteLinkInWorkspaceBrowser: () => true
}))

const { nativeChatLinkActions } = await import('./native-chat-link-target-actions')
const { useNativeChatLinkClick } = await import('./use-native-chat-link-actions')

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
const opener = vi.fn<WorkspaceHttpLinkBrowserOpener>(async () => null)
const openUrl = vi.fn(async (_url: string) => {})
const setActiveView = vi.fn()
const BACKGROUND = { focusOnCreate: false, selectWorktree: false }

beforeEach(() => {
  opener.mockReset()
  opener.mockImplementation(async () => null)
  reveal.mockClear()
  openUrl.mockClear()
  setActiveView.mockClear()
  store.owner = { kind: 'local' }
  Object.assign(window, { api: { ...window.api, shell: { ...window.api?.shell, openUrl } } })
  // Link settings as a user who opens links in Orca, with the link chooser on, has them.
  const settings = createGlobalSettingsFixture({
    openLinksInApp: true,
    openLinksInAppInBackground: false,
    terminalLinkClickBehavior: 'actions'
  })
  useAppStore.setState({ settings })
  registerHttpLinkStoreAccessor((): HttpLinkStoreState => ({
    settings,
    activeWorktreeId: 'current-wt',
    // Off the workspace tabs, so a foreground remote open would switch the view.
    activeView: 'activity',
    setActiveView,
    setActiveWorktree: () => {},
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    createBrowserTab: () => undefined
  }))
  registerWorkspaceHttpLinkBrowserOpener(opener)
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
})

/** Lets the opened tab report back, as the router's completion does after the open settles. */
async function settleOpen(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function linkActions(context: NativeChatFileLinkContext) {
  const actions = nativeChatLinkActions(URL, context)
  if (!actions) {
    throw new Error('expected web link actions')
  }
  return actions
}

describe('web links from a link context that opens them in the background', () => {
  it('image Link actions and middle-click open the Orca tab in the background', () => {
    void linkActions(POPOVER_CONTEXT).primary.run()

    expect(opener).toHaveBeenCalledTimes(1)
    expect(opener.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: 'folder:bot',
      url: URL,
      ...BACKGROUND
    })
  })

  it('keeps each chooser row on its own destination', () => {
    const actions = linkActions(POPOVER_CONTEXT)
    expect(actions.primary.external).toBe(false)
    expect(actions.alternate?.external).toBe(true)

    void actions.alternate?.run()

    expect(openUrl).toHaveBeenCalledWith(URL)
    expect(opener).not.toHaveBeenCalled()
  })

  it('a link click in the item text goes through the chooser and stays in the background', () => {
    const requests: LinkActionRequest[] = []
    function ItemTextLink(): React.JSX.Element {
      const onLinkClick = useNativeChatLinkClick(POPOVER_CONTEXT, (next) => requests.push(next), {
        current: null
      })
      return (
        <a href={URL} onClick={(event) => onLinkClick?.(event, URL)}>
          PR #7
        </a>
      )
    }
    render(<ItemTextLink />)

    fireEvent.click(screen.getByText('PR #7'), { button: 0, detail: 1 })
    expect(requests).toHaveLength(1)
    void requests[0]?.primary.run()

    expect(opener.mock.calls[0]?.[0]).toMatchObject(BACKGROUND)
  })

  it('a remote-owned link does not bring the workspace tabs on screen', () => {
    store.owner = { kind: 'ssh', connectionId: 'ssh-1' }

    void linkActions(POPOVER_CONTEXT).primary.run()

    expect(opener.mock.calls[0]?.[0]).toMatchObject(BACKGROUND)
    expect(setActiveView).not.toHaveBeenCalled()
  })

  it('a link context without the flag still opens the tab in front', () => {
    void linkActions(BOT_CONTEXT).primary.run()

    const request = opener.mock.calls[0]?.[0]
    expect(request).toMatchObject({ workspaceId: 'folder:bot', url: URL })
    expect(request).not.toHaveProperty('focusOnCreate')
    expect(request).not.toHaveProperty('selectWorktree')
  })
})

describe('the background open toast', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      }
    )
    render(<Toaster />)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('confirms a background Orca open once, and Show brings that page forward', async () => {
    opener.mockImplementation(async () => 'page-1')
    const actions = linkActions(POPOVER_CONTEXT)

    void actions.primary.run()
    void actions.primary.run()
    await settleOpen()

    expect(screen.getAllByText('Opened in background')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() =>
      expect(reveal).toHaveBeenCalledWith({ worktreeId: 'folder:bot', pageId: 'page-1' })
    )
  })

  it('stays quiet when the link goes to the system browser', async () => {
    void linkActions(POPOVER_CONTEXT).alternate?.run()
    await settleOpen()

    expect(openUrl).toHaveBeenCalledWith(URL)
    expect(screen.queryByText('Opened in background')).toBeNull()
  })

  it('stays quiet for a link that opens in front', async () => {
    void linkActions(BOT_CONTEXT).primary.run()
    await settleOpen()

    expect(opener).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Opened in background')).toBeNull()
  })
})
