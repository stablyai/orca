import { expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { BotChatBaseChat } from './bot-chat-tree-base'
import { overlayBotChats } from './bot-chat-tree-overlay'
import { botChatUnreadForTree } from './bot-chat-tree-rows'

function quietStatus(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: 'tab:leaf',
    state: 'done',
    prompt: '',
    receivedAt: 200,
    stateStartedAt: 200,
    connectionId: null,
    quiet: true,
    ...overrides
  }
}

it('does not report a first quiet completion without a visible reply as unread', () => {
  const agentList = { read: () => null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read method is used by this unit test.
  const agentListForTree = agentList as never
  const emptyMarks = {
    activityClearedAtByPaneKey: {},
    acknowledgedAgentsByPaneKey: {},
    manuallyUnreadTurnsByPaneKey: {}
  }
  const ackedMarks = {
    activityClearedAtByPaneKey: {},
    acknowledgedAgentsByPaneKey: { 'tab:leaf': 100 },
    manuallyUnreadTurnsByPaneKey: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies every activity mark read by the fallback path.
  const emptyMarksForTree = emptyMarks as never
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies every activity mark read by the fallback path.
  const ackedMarksForTree = ackedMarks as never

  const isUnreadWithEmptyMarks = botChatUnreadForTree({
    agentList: agentListForTree,
    readWindowlessMarks: () => emptyMarksForTree
  })
  const isUnreadWithAck = botChatUnreadForTree({
    agentList: agentListForTree,
    readWindowlessMarks: () => ackedMarksForTree
  })

  expect(isUnreadWithEmptyMarks('tab:leaf', quietStatus())).toBe(false)

  const withVisibleReply = quietStatus({
    stateStartedAt: 100,
    lastAssistantMessage: 'Old visible reply'
  })
  expect(isUnreadWithEmptyMarks('tab:leaf', withVisibleReply)).toBe(true)
  expect(isUnreadWithAck('tab:leaf', withVisibleReply)).toBe(false)
})

it('omits turnDone from overlayBotChats for a quiet completion without a visible reply', () => {
  const chat: BotChatBaseChat = {
    chatId: 'chat-1',
    paneKey: 'tab:leaf',
    title: 'Bot',
    origin: 'home',
    home: true,
    lastActiveAt: 200,
    closed: false,
    empty: false
  }
  const inputsValue = { runs: [], automationById: new Map() }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: overlayBotChats only reads runs and automationById from inputs.
  const inputs = inputsValue as never
  const live = {
    isUnread: undefined,
    tabTitles: new Map<string, string>(),
    tabbed: new Set<string>(),
    unseen: new Set<string>()
  }

  const silentRows = overlayBotChats([chat], inputs, {
    ...live,
    rowByPaneKey: new Map([['tab:leaf', quietStatus()]])
  })
  expect(silentRows[0]?.turnDone).toBeUndefined()

  const visibleRows = overlayBotChats([chat], inputs, {
    ...live,
    rowByPaneKey: new Map([
      [
        'tab:leaf',
        quietStatus({
          stateStartedAt: 100,
          lastAssistantMessage: 'Old visible reply'
        })
      ]
    ])
  })
  expect(visibleRows[0]?.turnDone).toEqual({ paneKey: 'tab:leaf', at: 100 })
})
