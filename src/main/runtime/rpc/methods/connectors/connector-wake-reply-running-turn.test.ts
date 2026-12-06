// A worker the bot starts names its Slack thread or DM only when the running turn's own record says
// that conversation's message opened it. The chat host, its journal, the seam that watches it, the
// RPC and its origin read are real; only which bot a session is comes from a stub.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === CHAT ? { id: BOT, agent: 'claude' } : null
}))

import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { ConnectorAsker } from '../../../../../shared/connector-asker-contract'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import {
  chatPaneKey,
  type ConversationChat,
  type ConversationChatHost
} from '../../../../external-conversations/external-conversation-chat'
import { DeliveryReceipts } from '../../../../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../../../../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../../../../external-conversations/external-conversation-link-index'
import { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as CHAT,
  HOST_TEST_THREAD
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { CONNECTOR_METHODS } from './connector'

const BOT = 'bot-a'
const PANE = chatPaneKey(CHAT)
const SHAPES = [
  { shape: 'channel thread', externalId: 'T1:C1:1712.000100:UBOT', channel: 'C1' },
  { shape: 'DM', externalId: 'T1:D0X:D0X:UBOT', channel: 'D0X' },
  { shape: 'DM thread', externalId: 'T1:D0X:1712.000200:UBOT', channel: 'D0X' }
]

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  db?.close()
  db = undefined
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method's handler, called with the params and context it reads.
const wakeReplyPlaceHandler = CONNECTOR_METHODS.find(
  (method) => method.name === 'connector.wakeReplyPlace'
)!.handler as (params: unknown, context: unknown) => Promise<unknown>

/** A bot chat linked to `externalId` on a real host and journal, watched as the connector does. */
async function linkedBotChat(externalId: string, channel: string) {
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  const current = rig
  setStructuredAgentSessionHost(current.host)
  const link: ExternalConversationLink = {
    source: 'slack',
    externalId,
    sessionId: CHAT,
    agent: 'claude',
    paneKey: PANE,
    bot: { kind: 'bot', botId: BOT },
    createdAt: 0
  }
  const workspace = { externalConversations: [link] }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: (id) => (id === 'wt' ? workspace : undefined),
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({ wt: workspace })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real host is what runtimeChatHost hands the seam.
  const chat = current.host as unknown as ConversationChat
  const chats: ConversationChatHost = {
    current: () => chat,
    ensure: async () => chat,
    onChanged: () => () => {}
  }
  const host: ExternalConversationHost = {
    chat: chats,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a linked bot chat reads only whether its bot may run.
    bots: { refusal: () => null } as unknown as ExternalConversationHost['bots']
  }
  db = new OrchestrationDb(':memory:')
  const orchestration = db
  const paneChanges = new Set<(change: AgentPaneChange) => void>()
  let row: AgentStatusIpcPayload | null = null
  const seam = new ExternalConversationSeam({
    store,
    receipts: new DeliveryReceipts(() => orchestration),
    onWorkspaceRemoved: () => () => {},
    readHookRow: (paneKey: string) => (paneKey === PANE ? row : null),
    onAgentPaneChange: (listener: (change: AgentPaneChange) => void) => {
      paneChanges.add(listener)
      return () => paneChanges.delete(listener)
    }
  })
  seam.watch(host, () => {})

  /** The turn `turnId` runs, opened by `opener` (a send's message id), or by itself when null. */
  const startTurn = async (turnId: string, opener: string | null) => {
    if (opener) {
      await current.host.settleLateDispatch({
        sessionId: CHAT,
        clientMessageId: opener,
        providerIdentity: { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: `u-${turnId}` }
      })
    }
    const identity = { provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid: turnId }
    current.providerEvents().appendLifecycleBatch!(
      `${turnId}-running`,
      [
        {
          kind: 'item',
          identity,
          body: {
            kind: 'turn',
            turnId,
            userItemId: opener ? agentJournalSubmissionKey(opener) : agentJournalItemKey(identity),
            state: 'running',
            startedAt: HOST_TEST_NOW
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
    await current.host.flushStreamedEvents(CHAT)
    await eventually(() =>
      expect(current.host.publishedWork(CHAT)?.activeTurn?.turnId).toBe(turnId)
    )
    row = {
      paneKey: PANE,
      state: 'working',
      prompt: '',
      connectionId: null,
      receivedAt: HOST_TEST_NOW,
      stateStartedAt: HOST_TEST_NOW,
      structuredHost: 'owned'
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only which pane changed.
    const change = { paneKey: PANE } as AgentPaneChange
    paneChanges.forEach((listener) => listener(change))
  }
  /** The turn `turnId`, opened by `opener`, ends; the host's feed reports it. */
  const endTurn = async (turnId: string, opener: string | null) => {
    const identity = { provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid: turnId }
    current.providerEvents().appendLifecycleBatch!(
      `${turnId}-completed`,
      [
        {
          kind: 'item',
          identity,
          body: {
            kind: 'turn',
            turnId,
            userItemId: opener ? agentJournalSubmissionKey(opener) : agentJournalItemKey(identity),
            state: 'completed',
            outcome: 'success',
            startedAt: HOST_TEST_NOW,
            completedAt: HOST_TEST_NOW + 1
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
    await current.host.flushStreamedEvents(CHAT)
    await eventually(() =>
      expect(current.host.publishedWork(CHAT)?.activeTurn?.turnId).not.toBe(turnId)
    )
  }
  const sendIds = async () => {
    const journal = (await current.host.conversation(CHAT)).journal
    return (await journal.reads.sendFingerprints()).map((send) => send.clientMessageId)
  }
  const draftIds = async () => (await current.drafts()).map((draft) => draft.messageId)
  /** The send `send` makes: sent at once, or queued behind a running turn and handed over when it
   *  ends; read when its turn starts. */
  const sent = async (send: () => Promise<unknown>): Promise<() => Promise<string>> => {
    const [sends, drafts] = [new Set(await sendIds()), new Set(await draftIds())]
    await send()
    let direct: string[] = []
    let queued: string[] = []
    // A queued card is listed once the host publishes it.
    await eventually(async () => {
      direct = (await sendIds()).filter((id) => !sends.has(id))
      queued = (await draftIds()).filter((id) => !drafts.has(id))
      expect(direct.length + queued.length).toBe(1)
    })
    return direct[0] ? async () => direct[0]! : () => current.handoffId(queued[0]!)
  }
  /** A Slack request from `channel`, sent to the chat as the connector sends it. */
  const deliver = async (text: string) => {
    const asker: ConnectorAsker = {
      userId: 'U1',
      name: 'Ann',
      role: 'owner',
      place: { kind: channel.startsWith('D') ? 'direct_message' : 'channel', id: channel },
      text,
      context: []
    }
    return sent(async () =>
      expect(
        await seam.send(host, { source: 'slack', externalId }, `d-${text}`, {
          text,
          asker,
          reply: { account: 'acct-1' }
        })
      ).toEqual({ outcome: 'accepted' })
    )
  }
  /** The owner types into the chat in Orca. */
  const typed = async (text: string) => {
    const { id, result } = current.send(text)
    await result
    return id
  }
  const placeAsked = () =>
    wakeReplyPlaceHandler(
      { sessionId: CHAT },
      {
        runtime: {
          bots: { enabled: () => true },
          getOrchestrationDb: () => orchestration,
          getExternalConversationSeam: () => seam,
          ensureStructuredAgentSessionHost: async () => {}
        },
        orchestrationCaller: {
          address: `orca_session_id:${CHAT}`,
          terminalHandle: null,
          paneKey: null,
          orcaSessionId: CHAT,
          sessionId: CHAT,
          workspaceId: 'w'
        }
      }
    )
  const place = () => seam.replyTarget(PANE)?.place
  return { startTurn, endTurn, deliver, typed, placeAsked, place, rig: current }
}

/** The send's id once it has one; a queued one is handed over after the running turn ends. */
async function idOf(send: () => Promise<string>): Promise<string> {
  let id = ''
  await eventually(async () => {
    id = await send()
  })
  return id
}

describe.each(SHAPES)('a $shape request', ({ externalId, channel }) => {
  it('names its place to a worker its own turn starts, even after an older turn’s late end', async () => {
    const chat = await linkedBotChat(externalId, channel)
    // A turn begun before the request, whose end the host reports only after it was admitted.
    const earlier = await chat.typed('earlier work')
    await chat.startTurn('earlier-turn', earlier)
    const ask = await chat.deliver('ask')
    await chat.endTurn('earlier-turn', earlier)
    const askId = await idOf(ask)
    await chat.startTurn('ask-turn', askId)
    expect(chat.place()).toBeTruthy()
    expect(await chat.placeAsked()).toEqual({ place: chat.place(), laterTurn: true })

    // That turn ends; the background work's finish wakes the chat on its own, its newest message
    // still the request.
    await chat.endTurn('ask-turn', askId)
    await chat.startTurn('wake-turn', null)
    expect(await chat.placeAsked()).toEqual({ place: null })
  })
})

describe('a turn no Slack request opened', () => {
  it('names no place: a turn typed in Orca after a request', async () => {
    const chat = await linkedBotChat('T1:D0X:D0X:UBOT', 'D0X')
    const ask = await idOf(await chat.deliver('ask'))
    await chat.startTurn('ask-turn', ask)
    await chat.endTurn('ask-turn', ask)
    const local = await chat.typed('typed in Orca')
    await chat.startTurn('typed-turn', local)
    expect(await chat.placeAsked()).toEqual({ place: null })
  })

  it('names no place: the turn after a request a Stop cancelled before the agent took it', async () => {
    const chat = await linkedBotChat('T1:D0X:D0X:UBOT', 'D0X')
    // The request reaches the agent, and the owner's Stop cancels it before the agent takes it.
    const ask = await idOf(await chat.deliver('ask'))
    await chat.rig.settleRejected(ask, 'Cancelled before it ran.')
    const again = await chat.typed('typed again')
    await chat.startTurn('typed-again', again)
    expect(await chat.placeAsked()).toEqual({ place: null })
  })

  it('names no place between turns', async () => {
    const chat = await linkedBotChat('T1:D0X:D0X:UBOT', 'D0X')
    const ask = await idOf(await chat.deliver('ask'))
    await chat.startTurn('ask-turn', ask)
    await chat.endTurn('ask-turn', ask)
    expect(await chat.placeAsked()).toEqual({ place: null })
  })
})

describe('a Slack request steered into a turn the agent began on its own', () => {
  it('names its place to a worker that turn starts', async () => {
    const chat = await linkedBotChat('T1:D0X:D0X:UBOT', 'D0X')
    // A background wake starts the turn; the request arrives while it runs and the agent takes it in.
    await chat.startTurn('wake-turn', null)
    const ask = await idOf(await chat.deliver('ask'))
    await eventually(async () =>
      expect((await chat.rig.submission(ask))?.handedOverAt).toBeDefined()
    )
    const turn = { provider: 'claude' as const, sessionId: HOST_TEST_THREAD, uuid: 'wake-turn' }
    await chat.rig.host.settleLateDispatch({
      sessionId: CHAT,
      clientMessageId: ask,
      providerIdentity: { ...turn, uuid: 'u-ask' },
      answeredInTurn: { turn, via: 'steer' }
    })
    // Named once the steer's settlement is written.
    await eventually(async () =>
      expect(await chat.placeAsked()).toEqual({ place: chat.place(), laterTurn: true })
    )
  })
})
