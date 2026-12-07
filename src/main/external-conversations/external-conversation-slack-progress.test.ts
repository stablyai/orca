import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import {
  slackProgressShown,
  slackProgressShownFor,
  type BotSlackProgress
} from '../../shared/bots/bot-slack-progress'
import { chatPaneKey } from './external-conversation-chat'
import { ChatTurns } from './external-conversation-chat-turns'
import { ConversationTurnActivity } from './external-conversation-turn-activity'
import type { ConversationEvent } from './external-conversation-events'

const sessionId = 'chat-1'
const paneKey = chatPaneKey(sessionId)
const STARTED = 1_000
const ENDED = 20_000
const PLACES = {
  dm: 'T0TEAM:D0DM:D0DM:U0BOT',
  dmThread: 'T0TEAM:D0DM:1712.000200:U0BOT',
  thread: 'T0TEAM:C0CHANNEL:1.0:U0BOT'
} as const

// One bot turn as ConversationEvents wires it: its start, what it runs, and its answered end.
async function botTurn(place: keyof typeof PLACES, setting: BotSlackProgress | undefined) {
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId: PLACES[place],
    sessionId,
    agent: 'claude',
    paneKey,
    bot: { kind: 'bot', botId: 'bot-1' },
    createdAt: 0
  }
  const events: ConversationEvent[] = []
  let row: AgentStatusIpcPayload = {
    paneKey,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: STARTED,
    stateStartedAt: STARTED,
    structuredHost: 'owned'
  }
  const linkedFor = () => ({ link, workspace: { worktreeId: 'wt', sshHostId: null } })
  const readHookRow = () => row
  const emit = (event: ConversationEvent) => events.push(event)
  const chats = new ChatTurns({
    setTimer: () => ({ cancel: () => {} }),
    now: () => ENDED,
    workerActivities: async () => null,
    linkedFor,
    emit,
    readHookRow,
    pendingPrompt: () => null,
    chatTurnOrigin: () => 'delivery',
    chatTurnDelivered: () => true,
    chatTurnDelivery: () => 'delivery-1',
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    promptsAudience: () => true,
    turnOpener: () => null,
    keepAdoptedTurn: () => {},
    turnStartedAt: () => null
  })
  const activity = new ConversationTurnActivity({
    emit,
    readHookRow,
    linkedFor,
    toldTurn: (key) => chats.toldTurn(key),
    activityShown: (shown) =>
      slackProgressShownFor([{ id: 'bot-1', slackProgress: setting }], shown),
    now: () => STARTED
  })
  const observe = () => [chats, activity].forEach((watcher) => watcher.observe(paneKey))
  observe()
  row = { ...row, toolName: 'Bash', toolInput: 'pnpm test' }
  observe()
  chats.news({
    kind: 'turn-ended',
    sessionId,
    outcome: 'success',
    readTurn: async () => ({ lastAssistantMessage: 'Done.' }),
    at: ENDED
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
  return events
}

const kinds = (events: ConversationEvent[]) => events.map((event) => event.kind)
const answer = (events: ConversationEvent[]) =>
  events.flatMap((event) => (event.kind === 'turn-ended' ? [event.lastAssistantMessage] : []))

describe("a bot's Slack progress setting", () => {
  it.each([
    ['dm', undefined, true],
    ['thread', undefined, true],
    ['dm', 'on', true],
    ['thread', 'on', true],
    ['dm', 'off-in-dms', false],
    ['dmThread', 'off-in-dms', false],
    ['thread', 'off-in-dms', true],
    ['dm', 'off', false],
    ['thread', 'off', false]
  ] as const)('in a %s set to %s tells activity: %s', async (place, setting, shown) => {
    const events = await botTurn(place, setting)
    expect(kinds(events)).toEqual(
      shown ? ['turn-started', 'activity', 'turn-ended'] : ['turn-started', 'turn-ended']
    )
    expect(answer(events)).toEqual(['Done.'])
  })

  it('never stops another source', () => {
    expect(slackProgressShown('off', { source: 'linear', externalId: 'issue-1' })).toBe(true)
  })
})
