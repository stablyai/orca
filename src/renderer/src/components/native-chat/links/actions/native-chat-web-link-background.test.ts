// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import type { MouseEvent } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { WorkspaceHttpLinkBrowserOpener } from '@/lib/browser/navigation/http-link-destinations'
import {
  registerHttpLinkStoreAccessor,
  registerWorkspaceHttpLinkBrowserOpener,
  type HttpLinkSourceOwner,
  type HttpLinkStoreState
} from '@/lib/browser/navigation/http-link-routing'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'

// Owner resolution is not under test here.
const store = vi.hoisted(() => ({
  owner: { kind: 'local' } as { kind: string; connectionId?: string }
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
  opener.mockClear()
  openUrl.mockClear()
  setActiveView.mockClear()
  store.owner = { kind: 'local' }
  Object.assign(window, { api: { ...window.api, shell: { ...window.api?.shell, openUrl } } })
  // Link settings as a user who opens links in Orca, with the link chooser on, has them.
  const settings = {
    ...useAppStore.getState().settings,
    openLinksInApp: true,
    openLinksInAppInBackground: false,
    terminalLinkClickBehavior: 'actions'
  } as AppState['settings']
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
    const { result } = renderHook(() =>
      useNativeChatLinkClick(POPOVER_CONTEXT, (next) => requests.push(next), { current: null })
    )
    const anchor = document.createElement('a')
    const click = {
      button: 0,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      clientX: 10,
      clientY: 20,
      detail: 1,
      currentTarget: anchor,
      preventDefault: () => {}
    } as unknown as MouseEvent<HTMLElement>

    result.current?.(click, URL)
    expect(requests).toHaveLength(1)
    void requests[0]?.primary.run()

    expect(opener.mock.calls[0]?.[0]).toMatchObject(BACKGROUND)
  })

  it('a remote-owned link does not bring the workspace tabs on screen', () => {
    store.owner = { kind: 'ssh', connectionId: 'ssh-1' } satisfies HttpLinkSourceOwner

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
