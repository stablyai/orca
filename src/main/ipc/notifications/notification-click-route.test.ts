import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'

const send = vi.fn()
const fakeWindow = {
  id: 1,
  isDestroyed: () => false,
  focus: vi.fn(),
  moveTop: vi.fn(),
  webContents: {
    send,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false
  }
} as unknown as BrowserWindow

vi.mock('electron', () => ({
  app: { focus: vi.fn() }
}))

vi.mock('../../window/app-window-registry', () => ({
  appWindowByKey: (key: string) =>
    key === MAIN_WINDOW_KEY ? { window: fakeWindow, key: MAIN_WINDOW_KEY } : undefined,
  isAppWindowRendererCrashed: () => false
}))

vi.mock('../../window/app-window-routing', () => ({
  ownerOfTab: () => MAIN_WINDOW_KEY
}))

vi.mock('../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true
}))

vi.mock('../../window/activation/focus-existing-window', () => ({
  safelyRevealWindow: vi.fn()
}))

vi.mock('../../runtime/window-ownership/workspace-identity-resolution', () => ({
  workspaceIdentityFor: (worktreeId: string) => composeWorktreeHostIdentity('local', worktreeId)
}))

vi.mock('../../host/quit-teardown-start-gate', () => ({
  quitTeardownStartGate: { hasStarted: () => false }
}))

import { selectWorkspace } from '../../window/ownership/workspace-selection'
import {
  openNotificationClickRoute,
  resolveNotificationClickRoute
} from './notification-click-route'

const LEAF_ID = '11111111-1111-4111-8111-111111111111'

describe('openNotificationClickRoute keepFolds through selectWorkspace', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends keepFolds on both ui:activateWorktree and ui:focusEditorTab for chat notifications', async () => {
    const paneKey = makePaneKey('structured-agent-session-sess-1', LEAF_ID)
    const route = resolveNotificationClickRoute('repo-1::/srv/repo', paneKey, true)
    expect(route).not.toBeNull()

    await openNotificationClickRoute(route!)

    expect(send).toHaveBeenNthCalledWith(
      1,
      'ui:activateWorktree',
      expect.objectContaining({
        repoId: 'repo-1',
        worktreeId: 'repo-1::/srv/repo',
        keepFolds: true
      })
    )
    expect(send).toHaveBeenNthCalledWith(2, 'ui:dismissWorkspaceOverlays')
    expect(send).toHaveBeenNthCalledWith(3, 'ui:focusEditorTab', {
      tabId: 'structured-agent-session-sess-1',
      worktreeId: 'repo-1::/srv/repo',
      paneKey,
      userInitiated: true,
      keepFolds: true
    })
  })

  it('sends keepFolds on both ui:activateWorktree and ui:focusTerminal for remote terminal notifications', async () => {
    const paneKey = makePaneKey('term-tab-1', LEAF_ID)
    const route = resolveNotificationClickRoute('repo-1::/srv/repo', paneKey, false)
    expect(route).not.toBeNull()

    await openNotificationClickRoute(
      route!,
      composeWorktreeHostIdentity('runtime:env-1', 'repo-1::/srv/repo')
    )

    expect(send).toHaveBeenNthCalledWith(
      1,
      'ui:activateWorktree',
      expect.objectContaining({
        repoId: 'repo-1',
        worktreeId: 'repo-1::/srv/repo',
        executionHostId: 'runtime:env-1',
        keepFolds: true
      })
    )
    expect(send).toHaveBeenNthCalledWith(2, 'ui:dismissWorkspaceOverlays')
    expect(send).toHaveBeenNthCalledWith(3, 'ui:focusTerminal', {
      tabId: 'term-tab-1',
      worktreeId: 'repo-1::/srv/repo',
      leafId: LEAF_ID,
      ackPaneKeyOnSuccess: paneKey,
      flashFocusedPane: true,
      scrollToBottomIfOutputSinceLastView: true,
      keepFolds: true
    })
  })

  it('sends keepFolds for folder-workspace chats and repo-only notifications, while preserving default selectWorkspace behavior', async () => {
    const folderPaneKey = makePaneKey('structured-agent-session-folder-1', LEAF_ID)
    const folderRoute = resolveNotificationClickRoute('folder:fw-1', folderPaneKey, true)
    expect(folderRoute).not.toBeNull()
    await openNotificationClickRoute(folderRoute!)
    expect(send).toHaveBeenCalledWith(
      'ui:activateWorktree',
      expect.objectContaining({
        worktreeId: 'folder:fw-1',
        keepFolds: true
      })
    )
    expect(send).toHaveBeenCalledWith('ui:focusEditorTab', {
      tabId: 'structured-agent-session-folder-1',
      worktreeId: 'folder:fw-1',
      paneKey: folderPaneKey,
      userInitiated: true,
      keepFolds: true
    })

    vi.clearAllMocks()
    const repoOnlyRoute = resolveNotificationClickRoute('repo-1::/srv/repo', undefined, false)
    expect(repoOnlyRoute).not.toBeNull()
    await openNotificationClickRoute(repoOnlyRoute!)
    expect(send).toHaveBeenNthCalledWith(
      1,
      'ui:activateWorktree',
      expect.objectContaining({
        repoId: 'repo-1',
        worktreeId: 'repo-1::/srv/repo',
        keepFolds: true
      })
    )
    expect(send).toHaveBeenCalledTimes(2)

    vi.clearAllMocks()
    await selectWorkspace(composeWorktreeHostIdentity('local', 'repo-1::/srv/repo'), {
      focus: true
    })
    const [, payload] = send.mock.calls[0] as [string, Record<string, unknown>]
    expect(payload.keepFolds).toBeUndefined()
  })
})
