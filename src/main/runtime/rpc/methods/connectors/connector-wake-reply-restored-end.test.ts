// A Slack request reaches a chat restored with an older turn whose end the host reports only after
// the request was admitted: that late end isn't the request's, so the request's own turn still names
// its thread or DM to a worker it starts; once that turn ends, a later background wake names none.
// The seam, its deliveries and turn watch, and the RPC are real; only the native chat host is faked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { origin } = vi.hoisted(() => ({ origin: vi.fn() }))
vi.mock('../orchestration/messaging/bot-turn-origin', () => ({ readBotTurnOrigin: origin }))
vi.mock('../../../../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) => (sessionId === CHAT ? { id: BOT } : null)
}))

import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionTurnCompletion,
  AgentSessionTurnCompletionEvent
} from '../../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import {
  chatPaneKey,
  type ConversationChat
} from '../../../../external-conversations/external-conversation-chat'
import { DeliveryReceipts } from '../../../../external-conversations/external-conversation-delivery-receipts'
import type { ExternalConversationHost } from '../../../../external-conversations/external-conversation-host'
import type { ExternalConversationLinkStore } from '../../../../external-conversations/external-conversation-link-index'
import { ExternalConversationSeam } from '../../../../external-conversations/external-conversation-seam'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { CONNECTOR_METHODS } from './connector'

const CHAT = '55555555-5555-4555-8555-555555555555'
const BOT = 'bot-a'
const ACCOUNT = 'acct-1'
const PANE = chatPaneKey(CHAT)
const EPOCH = 'e1'

const SHAPES = [
  { shape: 'channel thread', externalId: 'T1:C1:1712.000100:UBOT', channel: 'C1' },
  { shape: 'DM', externalId: 'T1:D0X:D0X:UBOT', channel: 'D0X' },
  { shape: 'DM thread', externalId: 'T1:D0X:1712.000200:UBOT', channel: 'D0X' }
]

let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
})
beforeEach(() => origin.mockReset())

const message = (itemId: string, deliveryOf?: string): AgentJournalRenderItem => ({
  itemId,
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: itemId }],
    ...(deliveryOf
      ? {
          connectorDelivery: {
            account: ACCOUNT,
            conversation: { source: 'slack', externalId: deliveryOf },
            deliveryId: `d-${itemId}`
          }
        }
      : {})
  }
})

// The chat's status row as its structured host publishes it.
const statusRow = (state: 'working' | 'done', at: number): AgentStatusIpcPayload => ({
  paneKey: PANE,
  state,
  prompt: '',
  connectionId: null,
  receivedAt: at,
  stateStartedAt: at,
  structuredHost: 'owned'
})

/** A restored bot chat linked to `externalId`, behind the real seam, watched as the connector does. */
function restoredChat(externalId: string) {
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
  // Each turn's own rows: the message that opened it.
  const turns = new Map<string, AgentJournalRenderItem>([['old-turn', message('typed-outside')]])
  let sequence = 10
  let row: AgentStatusIpcPayload | null = null
  let running: AgentJournalRenderItem | null = null
  // Where each send stands, by its message id; a Stop rejects one the agent never took.
  const sends = new Map<string, 'pending' | 'accepted' | 'rejected'>()
  // The reads of what each ended turn answered, with their signals; `hold` keeps the next one open.
  const attributionReads: AbortSignal[] = []
  let hold = false
  const paneChanges = new Set<(change: AgentPaneChange) => void>()
  const feed = new Set<(event: AgentSessionTurnCompletionEvent) => void>()
  const chat = {
    deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
    conversation: async () => {
      throw new Error('no carried cards here')
    },
    send: async (
      _caller: unknown,
      params: { envelope: { clientOperationId: string }; beforeRun?: () => void }
    ) => {
      params.beforeRun?.()
      sends.set(params.envelope.clientOperationId, 'pending')
      sequence += 1
      return {
        ok: true,
        value: { clientMessageId: 'sent', submission: { dispatchState: 'accepted' } }
      }
    },
    waitForSendSettlement: async () => undefined,
    publishedWork: () => ({
      working: running !== null,
      actionablePrompts: [],
      activeTurnOpener: running
    }),
    currentWork: () => null,
    subscribeTurnCompletions: (subscriber: {
      emit: (event: AgentSessionTurnCompletionEvent) => void
    }) => {
      feed.add(subscriber.emit)
      return () => feed.delete(subscriber.emit)
    },
    journalReads: async () => ({
      operationWindow: async () => {
        throw new Error('not read here')
      },
      submission: async (clientMessageId: string) => {
        const dispatchState = sends.get(clientMessageId)
        return dispatchState ? { clientMessageId, dispatchState } : undefined
      },
      turnAttribution: async (turnId: string, _through: number, signal?: AbortSignal) => {
        attributionReads.push(signal!)
        if (hold) {
          hold = false
          await new Promise(() => {})
        }
        const opener = turns.get(turnId) ?? null
        const stamp = opener?.body.kind === 'message' ? opener.body.connectorDelivery : undefined
        return {
          cursor: { epoch: EPOCH, sequence },
          turnItemId: opener ? turnId : null,
          opener,
          stamps: opener ? (stamp ? [stamp] : []) : null,
          messages: opener ? [opener] : null
        }
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host methods the seam reads, as runtimeChatHost hands them over.
  const native = chat as unknown as ConversationChat
  const host: ExternalConversationHost = {
    chat: { current: () => native, ensure: async () => native, onChanged: () => () => {} },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a linked bot chat reads only whether its bot may run.
    bots: { refusal: () => null } as unknown as ExternalConversationHost['bots']
  }
  db = new OrchestrationDb(':memory:')
  const orchestration = db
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

  /** The chat's lead starts a turn opened by `opener`, as its status row shows it. */
  const startTurn = (turnId: string, opener: AgentJournalRenderItem, at: number) => {
    turns.set(turnId, opener)
    running = opener
    row = statusRow('working', at)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only which pane changed.
    const change = { paneKey: PANE } as AgentPaneChange
    paneChanges.forEach((listener) => listener(change))
  }
  /** The host reports a turn's end, as its completion feed does. */
  const endTurn = async (turnId: string, at: number) => {
    sequence += 1
    running = null
    row = statusRow('done', at)
    feed.forEach((emit) =>
      emit({
        type: 'completion',
        completion: {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the seam's feed never reads a completion's scope.
          scope: {} as AgentSessionTurnCompletion['scope'],
          sessionId: CHAT,
          turnId,
          outcome: 'success',
          completedAt: at,
          journalCursor: { epoch: EPOCH, sequence }
        }
      })
    )
    // Its rows are read before the next start.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  const deliver = (text: string) =>
    seam.send(host, { source: 'slack', externalId }, `d-${text}`, {
      text,
      reply: { account: ACCOUNT }
    })
  /** A Stop cancels every send the agent hasn't taken. */
  const stop = () => {
    for (const [id, state] of sends) {
      if (state === 'pending') {
        sends.set(id, 'rejected')
      }
    }
  }
  const holdNextRead = () => {
    hold = true
  }
  return { seam, startTurn, endTurn, deliver, stop, holdNextRead, attributionReads }
}

const handler = (name: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method's handler, called with the params and context it reads.
  CONNECTOR_METHODS.find((method) => method.name === name)!.handler as (
    params: unknown,
    context: unknown
  ) => Promise<unknown>

/** `orca orchestration worker-start` asking, as the chat itself, where its running turn started. */
const placeAsked = (seam: ExternalConversationSeam) =>
  handler('connector.wakeReplyPlace')(
    { sessionId: CHAT },
    {
      runtime: {
        getOrchestrationDb: () => ({}),
        bots: { enabled: () => true },
        getExternalConversationSeam: () => seam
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

describe.each(SHAPES)(
  'a $shape request after a restored turn’s late end',
  ({ externalId, channel }) => {
    it('names its place to a worker its turn starts, and none to a later background wake', async () => {
      origin.mockResolvedValue({ source: 'slack', placeId: channel })
      const { seam, startTurn, endTurn, deliver } = restoredChat(externalId)

      expect(await deliver('ask')).toEqual({ outcome: 'accepted' })
      // The restored chat's older turn (continued outside Orca) is reported ended only now.
      await endTurn('old-turn', 2_000)
      startTurn('ask-turn', message('ask', externalId), 3_000)
      const place = seam.replyTarget(PANE)?.place
      expect(place).toBeTruthy()
      expect(await placeAsked(seam)).toEqual({ place })

      // The request's own turn ends; the background work's finish wakes the chat on its own.
      await endTurn('ask-turn', 4_000)
      startTurn('wake-turn', message('task-notification'), 5_000)
      expect(seam.deliveredTurn(CHAT)).toBe(false)
      expect(await placeAsked(seam)).toEqual({ place: null })
    })
  }
)

describe('a request a Stop cancelled before the agent took it', () => {
  it('lends no later turn its place', async () => {
    origin.mockResolvedValue({ source: 'slack', placeId: 'D0X' })
    const { seam, startTurn, endTurn, deliver, stop } = restoredChat('T1:D0X:D0X:UBOT')
    // The owner's own turn is running when the request arrives, and is stopped before taking it.
    startTurn('typed-turn', message('typed-in-orca'), 3_000)
    expect(await deliver('ask')).toEqual({ outcome: 'accepted' })
    stop()
    await endTurn('typed-turn', 4_000)

    // The owner types again: that turn is theirs, never the request's.
    startTurn('typed-again', message('typed-again'), 5_000)
    expect(seam.deliveredTurn(CHAT)).toBe(false)
    expect(await placeAsked(seam)).toEqual({ place: null })
  })
})

describe('an end still reading what it answered', () => {
  it('is withdrawn when a newer end comes first', async () => {
    const { endTurn, deliver, holdNextRead, attributionReads } = restoredChat('T1:D0X:D0X:UBOT')
    expect(await deliver('ask')).toEqual({ outcome: 'accepted' })
    holdNextRead()
    await endTurn('old-turn', 2_000)
    expect(attributionReads).toHaveLength(1)
    expect(attributionReads[0]!.aborted).toBe(false)
    await endTurn('another-turn', 2_500)
    expect(attributionReads[0]!.aborted).toBe(true)
  })
})
