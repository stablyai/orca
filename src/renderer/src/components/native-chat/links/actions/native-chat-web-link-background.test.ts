import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { WorkspaceHttpLinkBrowserOpener } from '@/lib/browser/navigation/http-link-destinations'
import {
  registerHttpLinkStoreAccessor,
  registerWorkspaceHttpLinkBrowserOpener,
  type HttpLinkSourceOwner,
  type HttpLinkStoreState
} from '@/lib/browser/navigation/http-link-routing'
import { handleNativeChatWebLink, type NativeChatWebLinkDeps } from './native-chat-web-link-actions'

const URL = 'https://github.com/acme/app/pull/7'
const opener = vi.fn<WorkspaceHttpLinkBrowserOpener>(async () => null)
const setActiveView = vi.fn()
const setActiveWorktree = vi.fn()

beforeEach(() => {
  opener.mockClear()
  setActiveView.mockClear()
  setActiveWorktree.mockClear()
  registerHttpLinkStoreAccessor((): HttpLinkStoreState => ({
    settings: { openLinksInApp: true, openLinksInAppInBackground: false },
    activeWorktreeId: 'current-wt',
    // Off the workspace tabs, so a foreground remote open would switch the view.
    activeView: 'activity',
    setActiveView,
    setActiveWorktree,
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {},
    unifiedTabsByWorktree: {},
    createBrowserTab: () => undefined
  }))
  registerWorkspaceHttpLinkBrowserOpener(opener)
})

const plainClick = {
  button: 0,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  clientX: 10,
  clientY: 20,
  detail: 1,
  preventDefault: () => {}
}

function deps(
  overrides: Partial<NativeChatWebLinkDeps> & { sourceOwner?: HttpLinkSourceOwner } = {}
): NativeChatWebLinkDeps {
  return {
    worktreeId: 'bot-wt',
    sourceOwner: { kind: 'local' },
    destinations: { primary: 'orca', alternate: 'system' },
    actionsEnabled: false,
    restoreFocus: () => {},
    request: () => {},
    ...overrides
  }
}

describe('chat web links opened in the background', () => {
  it('opens the Orca browser tab without selecting its workspace or taking focus', () => {
    handleNativeChatWebLink(plainClick, URL, deps({ background: true }))

    expect(opener).toHaveBeenCalledTimes(1)
    expect(opener.mock.calls[0]?.[0]).toMatchObject({
      workspaceId: 'bot-wt',
      url: URL,
      focusOnCreate: false,
      selectWorktree: false
    })
  })

  it('keeps the background placement for the destination picked from the link actions', () => {
    const requests: LinkActionRequest[] = []
    handleNativeChatWebLink(
      plainClick,
      URL,
      deps({ background: true, actionsEnabled: true, request: (next) => requests.push(next) })
    )
    expect(opener).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)

    void requests[0]?.primary.run()

    expect(opener.mock.calls[0]?.[0]).toMatchObject({ focusOnCreate: false, selectWorktree: false })
  })

  it('a remote-owned link does not bring the workspace tabs on screen', () => {
    handleNativeChatWebLink(
      plainClick,
      URL,
      deps({ background: true, sourceOwner: { kind: 'ssh', connectionId: 'ssh-1' } })
    )

    expect(opener.mock.calls[0]?.[0]).toMatchObject({ focusOnCreate: false, selectWorktree: false })
    expect(setActiveView).not.toHaveBeenCalled()
  })
})
