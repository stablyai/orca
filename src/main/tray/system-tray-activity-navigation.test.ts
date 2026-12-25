import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/workspace/identity/floating-workspace-id'

const mocks = vi.hoisted(() => ({
  openNotificationClickRoute: vi.fn().mockResolvedValue(undefined),
  routeBotOpenInMain: vi.fn().mockResolvedValue(true),
  selectWorkspace: vi.fn().mockResolvedValue(true),
  dismissWorkspaceOverlaysIn: vi.fn(),
  quitStarted: false
}))

vi.mock('../ipc/notifications/notification-click-route', () => ({
  dismissWorkspaceOverlaysIn: mocks.dismissWorkspaceOverlaysIn,
  openNotificationClickRoute: mocks.openNotificationClickRoute,
  resolveNotificationClickRoute: (worktreeId: string, paneKey: string, isChat: boolean) => ({
    worktreeId,
    repoId: worktreeId.includes('::') ? worktreeId.split('::')[0] : null,
    paneKey,
    paneTarget: { tabId: paneKey.split(':')[0], leafId: paneKey.split(':')[1] },
    isChat
  })
}))
vi.mock('../window/ownership/bot-open-routing', () => ({
  routeBotOpenInMain: mocks.routeBotOpenInMain
}))
vi.mock('../window/ownership/workspace-selection', () => ({
  selectWorkspace: mocks.selectWorkspace
}))
vi.mock('../startup/quit/quit-teardown-start-gate', () => ({
  quitTeardownStartGate: { hasStarted: () => mocks.quitStarted }
}))

import { openMenuBarActivityTarget } from './system-tray-activity-navigation'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.quitStarted = false
})

describe('openMenuBarActivityTarget', () => {
  it('routes workspace pane clicks through openNotificationClickRoute', async () => {
    await openMenuBarActivityTarget({
      kind: 'workspace',
      worktreeId: 'repo-1::/a',
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      paneKey: 'tab-1:leaf-2',
      isChat: true
    })
    expect(mocks.openNotificationClickRoute).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreeId: 'repo-1::/a',
        paneKey: 'tab-1:leaf-2',
        isChat: true
      }),
      workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-1::/a')
    )
  })

  it('routes bot clicks through routeBotOpenInMain for both chat and home targets', async () => {
    await openMenuBarActivityTarget({
      kind: 'bot',
      botId: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: 'folder:bot-1',
      sessionId: 'sess-1'
    })
    expect(mocks.routeBotOpenInMain).toHaveBeenCalledWith(
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: 'folder:bot-1',
        botId: 'bot-1',
        target: { kind: 'chat', sessionId: 'sess-1' }
      },
      mocks.dismissWorkspaceOverlaysIn
    )

    await openMenuBarActivityTarget({
      kind: 'bot',
      botId: 'bot-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      homeWorkspaceKey: 'folder:bot-1'
    })
    expect(mocks.routeBotOpenInMain).toHaveBeenLastCalledWith(
      {
        hostId: LOCAL_EXECUTION_HOST_ID,
        homeWorkspaceKey: 'folder:bot-1',
        botId: 'bot-1',
        target: { kind: 'home' }
      },
      mocks.dismissWorkspaceOverlaysIn
    )
  })

  it('routes bare workspace and floating terminal clicks through selectWorkspace with focus', async () => {
    await openMenuBarActivityTarget({
      kind: 'workspace',
      worktreeId: FLOATING_TERMINAL_WORKTREE_ID,
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    expect(mocks.selectWorkspace).toHaveBeenCalledWith(
      workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, FLOATING_TERMINAL_WORKTREE_ID),
      expect.objectContaining({ focus: true })
    )
  })
})
