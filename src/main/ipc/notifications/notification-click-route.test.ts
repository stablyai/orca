import { assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { botItemPaneKey } from '../../../shared/bots/bot-notification-pane-keys'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'

const send = vi.fn()

vi.mock('electron', () => ({ app: { focus: vi.fn() } }))
vi.mock('../ui', () => ({
  getTrustedUIRendererWindow: () => ({ isDestroyed: () => false, webContents: { send } })
}))
vi.mock('../../window/activation/focus-existing-window', () => ({ safelyRevealWindow: vi.fn() }))
vi.mock('../../window/activation/foreground-activation-policy', () => ({
  isBackgroundLaunch: () => true
}))

const { openNotificationClickRoute, resolveChatNoticeClickRoute } =
  await import('./notification-click-route')

describe('resolveChatNoticeClickRoute', () => {
  beforeEach(() => {
    send.mockReset()
  })

  it('opens the notice chat as a user-initiated tab focus and gives item notices no route', async () => {
    const worktreeId = 'folder:bot-home'
    const paneKey = chatPaneKey('session-1')
    const route = resolveChatNoticeClickRoute(worktreeId, paneKey)

    assert(route, 'chat notices route their click')
    await openNotificationClickRoute(route)
    expect(send).toHaveBeenCalledExactlyOnceWith('ui:focusEditorTab', {
      tabId: parsePaneKey(paneKey)?.tabId,
      worktreeId,
      paneKey,
      userInitiated: true
    })
    expect(
      resolveChatNoticeClickRoute(
        worktreeId,
        botItemPaneKey('0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b')
      )
    ).toBeNull()
  })
})
