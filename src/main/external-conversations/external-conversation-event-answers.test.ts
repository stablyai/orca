// Which requests a turn's events say it answers, read from its journal, never from arrival order.
import { expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import { chatPaneKey, type ChatNews } from './external-conversation-chat'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { ConversationEvents, type ConversationEventsDeps } from './external-conversation-events'

const paneKey = chatPaneKey('chat-1')
const stamp = (source: string, deliveryId: string, carried?: string[]) => ({
  account: `${source}:account`,
  conversation: { source, externalId: `${source}:topic` },
  deliveryId,
  ...(carried ? { carried } : {})
})
const message = (fields: Partial<AgentJournalMessageItem>) => ({
  itemId: 'opener',
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message' as const, role: 'user' as const, blocks: [], ...fields }
})

function chat(source: 'lark' | 'slack', fields: Partial<AgentJournalMessageItem>, marked = true) {
  const link: ExternalConversationLink = {
    source,
    externalId: `${source}:topic`,
    sessionId: 'chat-1',
    agent: 'claude',
    paneKey,
    bot: { kind: 'bot', botId: 'bot-1' },
    createdAt: 0
  }
  const folder = { id: 'folder-1', externalConversations: [link] }
  const row = {
    paneKey,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: 1_000,
    stateStartedAt: 1_000,
    structuredHost: 'owned',
    toolName: 'Bash',
    toolInput: 'pnpm test'
  } satisfies AgentStatusIpcPayload
  let opened = true
  let change: (change: AgentPaneChange) => void = () => {}
  let news: (news: ChatNews) => void = () => {}
  const deps = {
    store: {
      getRepos: () => [],
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: () => folder,
      updateFolderWorkspace: () => {}
    },
    readHookRow: () => row,
    onAgentPaneChange: (listener: typeof change) => {
      change = listener
      return () => {}
    },
    onChatNews: (listener: typeof news) => {
      news = listener
      return () => {}
    },
    pendingPrompt: () => null,
    pendingPrompts: () => [],
    promptStanding: () => 'unknown',
    chatTurnOrigin: () => (marked ? 'delivery' : 'local'),
    chatTurnDelivered: () => marked,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => false,
    workLinks: async () => [],
    workerActivities: async () => null,
    promptsAudience: () => true,
    turnOpener: () => (opened ? message(fields) : null),
    asyncQuestionOpener: () => null,
    openAsyncQuestionId: () => null,
    replyFill: () => async () => ({ covered: new Set([`${source}:topic`]), paused: true }),
    setTimer: () => ({ cancel: () => {} }),
    now: () => 2_000
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs of what a told turn reads
  const events = new ConversationEvents(deps as unknown as ConversationEventsDeps)
  const told: {
    kind: string
    answers?: readonly string[]
    paused?: true
    turnId?: number | null
  }[] = []
  events.watch((event) =>
    told.push(
      ...(event.kind === 'snapshot'
        ? event.conversations.map((c) => ({ ...c, kind: 'snapshot' }))
        : [event])
    )
  )
  return {
    told,
    observe: (at = 1_500, hasOpener = true) => {
      opened = hasOpener
      row.stateStartedAt = at
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pane is read
      change({ paneKey } as AgentPaneChange)
    },
    end: (turn: EndedChatTurn) =>
      news({
        kind: 'turn-ended',
        sessionId: 'chat-1',
        outcome: 'failure',
        readTurn: async () => turn,
        at: 3_000
      })
  }
}

it('names the requests a turn opened with, and at its end those that joined it, and its own pause', async () => {
  const { told, observe, end } = chat('lark', {
    connectorDelivery: stamp('lark', 'om_1', ['om_0'])
  })
  observe()
  expect(told.map(({ kind, answers }) => [kind, answers])).toEqual([
    ['snapshot', ['om_1', 'om_0']],
    ['activity', ['om_1', 'om_0']]
  ])
  end({
    turnItemId: 'turn-1',
    stamps: [stamp('lark', 'om_1', ['om_0']), stamp('lark', 'om_2'), stamp('slack', 'Ev1')]
  })
  await vi.waitFor(() =>
    expect(told.at(-1)).toMatchObject({
      kind: 'turn-ended',
      answers: ['om_1', 'om_0', 'om_2'],
      paused: true
    })
  )
})

it('names the requests a paused turn goes on with, and none for a turn typed in Orca', () => {
  const origin = [stamp('lark', 'om_1'), stamp('lark', 'om_2')]
  const claim = { origin, cutTurnId: 'turn-1', cutKind: 'usage_limit' as const }
  const resumed = chat('lark', { connectorClaim: claim })
  resumed.observe()
  expect(resumed.told.at(-1)).toMatchObject({ kind: 'activity', answers: ['om_1', 'om_2'] })
  const typed = chat('lark', {})
  typed.observe()
  expect(typed.told.at(-1)).toMatchObject({ kind: 'activity', answers: [] })
})

it('adds nothing to a Slack chat’s events', () => {
  const { told, observe } = chat('slack', { connectorDelivery: stamp('slack', 'Ev1') })
  observe()
  expect(told.map((event) => 'answers' in event)).toEqual([false, false])
})

it('hears a Lark turn by its request alone, after a restart and right after another turn', async () => {
  const fields = { connectorDelivery: stamp('lark', 'om_1') }
  const { told, observe, end } = chat('lark', fields, false)
  observe()
  expect(told).toMatchObject([
    { kind: 'snapshot', turnId: 1_000, answers: ['om_1'] },
    { kind: 'activity', turnId: 1_000, answers: ['om_1'] }
  ])
  // A leftover turn that answered no request: its words stay in Orca.
  end({ turnItemId: 'turn-1', stamps: [], lastAssistantMessage: 'Cleaned up.' })
  await vi.waitFor(() => {
    observe(4_000)
    expect(told.slice(2).map(({ kind }) => kind)).toEqual(['turn-started', 'activity'])
  })
})

it('hears no unmarked turn of a Slack chat, nor one typed in Orca', () => {
  for (const [source, fields] of [
    ['slack', { connectorDelivery: stamp('slack', 'Ev1') }],
    ['lark', {}]
  ] as const) {
    const { told, observe } = chat(source, fields, false)
    observe()
    expect(told).toMatchObject([{ kind: 'snapshot', turnId: null }])
  }
})

it('says a turn paused when recovery recorded its pause first, not one another turn cut', async () => {
  const limit = { category: 'usage_limit' as const }
  const paused = async (cutBy: string, claimMessageId?: string) => {
    const row = {
      ...stamp('lark', 'om_1'),
      sessionId: 'chat-1',
      cut: { turnId: cutBy, kind: 'usage_limit' },
      ...(claimMessageId ? { claimMessageId } : {})
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an already cut row is only read
    const journal = { read: async () => [row], fillOutcomes: async () => false } as never
    const fill = conversationReplyFill(
      () => journal,
      () => {}
    )
    const turn = { sessionId: 'chat-1', turnItemId: 'turn-1', stamps: [stamp('lark', 'om_1')] }
    return fill({
      ...turn,
      outcome: 'failure',
      failure: limit,
      prose: '',
      bot: true,
      links: []
    })
  }
  expect((await paused('turn-1')).paused).toBe(true)
  expect((await paused('turn-0')).paused).toBe(false)
  // Its continuation already runs.
  expect((await paused('turn-1', 'continue-1')).paused).toBe(false)
})

it('hears a Lark turn whose opening message comes after its row reads working', async () => {
  for (const [source, dated, heard] of [
    ['lark', 4_000, ['turn-started', 'activity']],
    ['lark', 4_050, ['turn-started', 'activity']],
    ['slack', 4_000, []]
  ] as const) {
    const fields = { connectorDelivery: stamp(source, 'om_2') }
    const { told, observe, end } = chat(source, fields, false)
    end({ turnItemId: 'turn-1', stamps: [] })
    observe(4_000, false)
    expect(told).toHaveLength(1)
    observe(dated)
    observe(dated)
    expect(told.slice(1).map(({ kind }) => kind)).toEqual(heard)
  }
})
