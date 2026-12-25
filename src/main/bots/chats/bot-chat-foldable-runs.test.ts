import { expect, it } from 'vitest'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { agentSessionRecordFixture } from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { BotChatHostChat } from '../../../shared/bots/chat-tree/bot-chat-tree-homes'
import { withFoldableRuns } from './bot-chat-foldable-runs'

const runIn = (
  chatId: string,
  result: Partial<Pick<AutomationRun, 'outputSnapshot' | 'error'>> = {}
): AutomationRun => ({
  id: `run:${chatId}`,
  automationId: 'automation',
  title: 'Disk check',
  scheduledFor: 1,
  status: 'completed',
  trigger: 'scheduled',
  workspaceId: null,
  sessionKind: 'chat',
  chatSessionId: chatId,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: 1,
  dispatchedAt: 1,
  createdAt: 1,
  ...result
})

const chatOf = (chatId: string, failedTotal = 0): BotChatHostChat => ({
  chatId,
  title: 'Disk check',
  origin: 'automation',
  live: 'idle',
  lastActiveAt: 1,
  unread: false,
  closed: false,
  running: [],
  runningTotal: 0,
  finished: [],
  finishedTotal: failedTotal,
  failedTotal
})

it('counts a run as quiet only when it reported nothing in a chat of its own', async () => {
  const runs = [
    runIn('quiet'),
    runIn('person-wrote'),
    runIn('answered-later'),
    runIn('failed-worker'),
    runIn('reported', {
      outputSnapshot: {
        format: 'plain_text',
        content: 'Disk full',
        capturedAt: 1,
        truncated: false
      }
    }),
    runIn('result-unavailable', { error: 'Answered in another turn' })
  ]
  const ended = agentSessionConversationView({
    ...agentSessionRecordFixture(),
    lastTurn: { state: 'settled', outcome: 'success', at: 1 }
  })
  const { chats, quietRunChatIds } = await withFoldableRuns(
    [
      chatOf('quiet'),
      chatOf('person-wrote'),
      chatOf('answered-later'),
      chatOf('failed-worker', 1),
      chatOf('reported'),
      chatOf('result-unavailable'),
      chatOf('run-not-kept')
    ],
    { runs },
    { rootOf: (sessionId) => sessionId },
    { getRecord: () => ended },
    async (ids) =>
      new Map(
        ids
          .filter((id) => id !== 'person-wrote')
          .map((id) => [id, { runId: `run:${id}`, singleTurn: id !== 'answered-later' }])
      )
  )

  expect([...quietRunChatIds]).toEqual(['quiet'])
  expect(chats.filter((chat) => chat.foldableRunOf).map((chat) => chat.chatId)).toEqual([
    'quiet',
    'answered-later',
    'failed-worker',
    'reported',
    'result-unavailable'
  ])
})
