import { assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { botItemPaneKey } from '../../../shared/bots/chats/bot-notification-pane-keys'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { OwnerNotice } from '../../runtime/push/notifications/runtime-mobile-notification-controller'
import type { BotItemEventRecord } from '../../bots/bot-items-schema'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../shared/bots/items/bot-item.test-fixture'

const send = vi.fn()
const selectWorkspace = vi.fn((_ws, opts?: { afterSelect?: (win: unknown) => void }) => {
  opts?.afterSelect?.({ webContents: { send } })
  return Promise.resolve(true)
})

vi.mock('../../window/ownership/workspace-selection', () => ({ selectWorkspace }))

const { openNotificationClickRoute, resolveChatNoticeClickRoute, resolveOwnerNoticeClickTarget } =
  await import('./notification-click-route')
const { notifyBotItemQuestion } = await import('../../bots/bot-item-question-notice')
const { notifyBotCouldNotFinish } = await import('../../bots/automations/bot-could-not-finish')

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
    expect(send.mock.calls).toEqual([
      ['ui:dismissWorkspaceOverlays'],
      [
        'ui:focusEditorTab',
        { tabId: parsePaneKey(paneKey)?.tabId, worktreeId, paneKey, userInitiated: true }
      ]
    ])
    expect(
      resolveChatNoticeClickRoute(
        worktreeId,
        botItemPaneKey('0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b')
      )
    ).toBeNull()
  })
})

describe('resolveOwnerNoticeClickTarget', () => {
  const bot = makeTestBot({ folderWorkspaceId: 'bot-home' })

  const raised = (raise: (notify: (notice: OwnerNotice) => void) => void): OwnerNotice => {
    const notices: OwnerNotice[] = []
    raise((notice) => notices.push(notice))
    expect(notices).toHaveLength(1)
    return notices[0]!
  }

  it('opens the item page over its bot when an item question notice is clicked (#73869)', () => {
    const itemUid = '0b6e2f1a-4c3d-4e5f-8a9b-1c2d3e4f5a6b'
    const asked: BotItemEventRecord = {
      id: 1,
      itemUid,
      kind: 'status',
      actor: { kind: 'bot', botId: bot.id, chatId: 'chat-home' },
      data: { to: 'needs_you' },
      createdAt: 0
    }
    const notice = raised((notify) =>
      notifyBotItemQuestion({ notify }, bot, makeTestBotItem(3, { uid: itemUid }), [asked])
    )
    expect(resolveOwnerNoticeClickTarget(notice)).toEqual({
      kind: 'bot',
      request: {
        hostId: 'local',
        homeWorkspaceKey: 'folder:bot-home',
        botId: 'bot-1',
        target: { kind: 'item', uid: itemUid }
      }
    })
  })

  it("opens the bot's home through the bot-open path when a notice has no chat to open", () => {
    const notice = raised((notify) =>
      notifyBotCouldNotFinish({ notify }, bot, { name: 'Nightly' }, { title: 't', body: 'b' })
    )
    expect(resolveOwnerNoticeClickTarget(notice)).toEqual({
      kind: 'bot',
      request: {
        hostId: 'local',
        homeWorkspaceKey: 'folder:bot-home',
        botId: 'bot-1',
        target: { kind: 'home' }
      }
    })
  })
})
