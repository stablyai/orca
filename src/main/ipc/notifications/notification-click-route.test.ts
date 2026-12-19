import { assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { botItemPaneKey } from '../../../shared/bots/bot-notification-pane-keys'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'

const send = vi.fn()
const selectWorkspace = vi.fn((_ws, opts?: { afterSelect?: (win: unknown) => void }) => {
  opts?.afterSelect?.({ webContents: { send } })
  return Promise.resolve(true)
})

vi.mock('../../window/ownership/workspace-selection', () => ({ selectWorkspace }))

const { openNotificationClickRoute, resolveOwnerNoticeClickRoute } =
  await import('./notification-click-route')

describe('resolveOwnerNoticeClickRoute', () => {
  beforeEach(() => {
    send.mockReset()
    selectWorkspace.mockClear()
  })

  it('opens a bot chat notice as a user-initiated tab focus without seeding a terminal', async () => {
    const worktreeId = 'folder:bot-home'
    const paneKey = chatPaneKey('session-1')
    const route = resolveOwnerNoticeClickRoute(worktreeId, paneKey)

    assert(route, 'chat notices route their click')
    await openNotificationClickRoute(route)
    expect(selectWorkspace).toHaveBeenCalledWith(
      'local|folder:bot-home',
      expect.objectContaining({
        focus: true,
        ownerTabId: parsePaneKey(paneKey)?.tabId,
        providesInitialSurface: true
      })
    )
    expect(send).toHaveBeenCalledExactlyOnceWith('ui:focusEditorTab', {
      tabId: parsePaneKey(paneKey)?.tabId,
      worktreeId,
      paneKey,
      userInitiated: true,
      executionHostId: 'local'
    })
  })

  it('routes bot item notices to the bot home and item key without treating the key as a tab', async () => {
    const worktreeId = 'folder:bot-home'
    const paneKey = botItemPaneKey('0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b')
    const route = resolveOwnerNoticeClickRoute(worktreeId, paneKey)

    assert(route, 'bot item notices route their click')
    expect(route.botItemUid).toBe('0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b')
    expect(route.paneTarget).toBeNull()
    await openNotificationClickRoute(route)
    expect(selectWorkspace).toHaveBeenCalledWith(
      'local|folder:bot-home',
      expect.objectContaining({
        focus: true,
        providesInitialSurface: true
      })
    )
    expect(selectWorkspace.mock.calls[0]?.[1]).not.toHaveProperty('ownerTabId')
    expect(send).toHaveBeenCalledExactlyOnceWith('ui:focusEditorTab', {
      tabId: '',
      worktreeId,
      paneKey,
      userInitiated: true,
      executionHostId: 'local'
    })
  })

  it('routes home-only bot notices to the folder workspace without seeding a terminal', async () => {
    const worktreeId = 'folder:bot-home'
    const route = resolveOwnerNoticeClickRoute(worktreeId, undefined)

    assert(route, 'home-only notices route their click')
    expect(route.paneTarget).toBeNull()
    await openNotificationClickRoute(route)
    expect(selectWorkspace).toHaveBeenCalledWith(
      'local|folder:bot-home',
      expect.objectContaining({
        focus: true,
        providesInitialSurface: true
      })
    )
    expect(send).not.toHaveBeenCalled()
  })

  it('returns null for unrecognized owner notice pane keys', () => {
    expect(resolveOwnerNoticeClickRoute('folder:bot-home', 'unknown:123')).toBeNull()
  })
})
