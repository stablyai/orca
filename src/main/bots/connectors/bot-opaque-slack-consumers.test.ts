import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type {
  ConnectorAsker,
  ConnectorConversation
} from '../../../shared/connectors/connector-cloud-contract'
import type {
  ExternalConversationLink,
  SlackPlace
} from '../../../shared/connectors/external-conversation-link'
import {
  connectorDeliveryReply,
  slackActionAcknowledgement
} from '../../external-conversations/connector-acknowledgement'
import { botChatFor } from '../../external-conversations/external-conversation-bots'
import type { ExternalConversationLinkStore } from '../../external-conversations/external-conversation-links'
import type { ReplyTarget } from '../../external-conversations/external-conversation-types'
import { dispatchDelivery, type SendDelivery } from '../../connector-cloud/connector-deliveries'
import { fakeMachine, fakeSeam } from '../../connector-cloud/fake-connector-seam.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { actAsBot, type ConnectorActError } from '../../runtime/rpc/methods/connector-act'
import { wakingMessageRef } from '../../runtime/rpc/methods/connector-react'
import { readBotTurnStart } from '../../runtime/rpc/methods/orchestration/messaging/bot-turn-origin'
import { readBotTurn } from '../../runtime/rpc/methods/orchestration/messaging/bot-turn-read'
import { handleBotItemAskPress, type BotItemAskPressDeps } from '../bot-item-ask-press'
import {
  botItemQuestionPostId,
  botItemQuestionThread,
  slackChannelThreadPlace,
  type OriginThread
} from '../bot-item-question-origin-card'
import { BotItemsStore } from '../bot-items-store'
import type { BotRequestRecord } from '../requests/bot-request-view'
import { botRequestAnswerRef } from '../requests/bot-request-view'
import { connectorOpenerActsFor, workspaceOfConversation } from '../access/bot-stamped-askers'
import { wakeReplyPlace } from './bot-wake-reply-place'

const NOW = 1_800_000_000_000
const TEAM_ID = 'T1'
const CHANNEL_ID = 'C1'
const THREAD_TS = '1800000000.000100'
const MESSAGE_TS = '1800000000.000200'
const THREAD_REF = `slack:${TEAM_ID}:${CHANNEL_ID}:${THREAD_TS}`
const MESSAGE_REF = `${THREAD_REF}:${MESSAGE_TS}`
const THREAD_URL = `https://app.slack.com/client/${TEAM_ID}/${CHANNEL_ID}/thread/${CHANNEL_ID}-${THREAD_TS}`
const OPAQUE: ConnectorConversation = { source: 'slack', externalId: 'trigger:sha256deadbeef' }
const PLACE: SlackPlace = { teamId: TEAM_ID, channelId: CHANNEL_ID, threadTs: THREAD_TS }

const stores: BotItemsStore[] = []
const dbs: OrchestrationDb[] = []

afterEach(() => {
  setStructuredAgentSessionHost(null)
  stores.splice(0).forEach((store) => store.dispose())
  dbs.splice(0).forEach((db) => db.close())
})

function sendDelivery(
  deliveryId: string,
  overrides: Partial<SendDelivery> = {},
  askerOverrides: Partial<ConnectorAsker> = {}
): SendDelivery {
  return {
    kind: 'send',
    deliveryId,
    conversation: OPAQUE,
    expiresAt: NOW + 60_000,
    text: 'Check this thread',
    asker: {
      userId: 'U1',
      name: 'Sam',
      role: 'member',
      place: { kind: 'public_channel', id: CHANNEL_ID },
      text: 'Check this thread',
      context: [],
      messageRef: MESSAGE_REF,
      ...askerOverrides
    },
    ...overrides
  }
}

function replyTarget(slackPlace?: SlackPlace): ReplyTarget {
  return {
    key: OPAQUE,
    turnId: NOW,
    worktreeId: folderWorkspaceKey('workspace'),
    bot: { kind: 'bot', botId: 'bot1' },
    place: 'Slack (#ops)',
    ...(slackPlace ? { slackPlace } : {})
  }
}

describe('opaque Slack thread consumers', () => {
  it('marks directed Slack requests and dispatches with seam.slackPlaceOf only when slackPlace is known', async () => {
    const primary = sendDelivery('d1', { mentioned: true })
    const carried = sendDelivery('d2', { bareMention: true })
    const plain = sendDelivery('d3')
    const wrongChannel = sendDelivery(
      'd4',
      { mentioned: true },
      { place: { kind: 'public_channel', id: 'C9' } }
    )

    expect(
      connectorDeliveryReply('acct-1', primary, [carried, plain, wrongChannel], PLACE)
    ).toEqual({
      reply: {
        account: 'acct-1',
        carried: ['d2', 'd3', 'd4'],
        directedSlack: [
          { deliveryId: 'd1', messageRef: MESSAGE_REF },
          { deliveryId: 'd2', messageRef: MESSAGE_REF }
        ]
      }
    })
    expect(connectorDeliveryReply('acct-1', primary, [carried], null)).toEqual({
      reply: {
        account: 'acct-1',
        carried: ['d2']
      }
    })

    for (const resolvedPlace of [PLACE, null]) {
      const fake = fakeSeam()
      fake.calls.slackPlaceOf.mockReturnValue(resolvedPlace)
      const machine = fakeMachine(() => fake)
      const dispatched = dispatchDelivery(
        fake.seam,
        machine.conversationHost(),
        machine,
        primary,
        () => 60_000,
        [carried],
        'acct-1'
      )
      await dispatched?.done
      expect(fake.calls.slackPlaceOf).toHaveBeenCalledWith(OPAQUE)
      const message = fake.calls.send.mock.calls[0]?.[3]
      expect(message).toEqual(
        resolvedPlace
          ? expect.objectContaining({
              reply: expect.objectContaining({
                directedSlack: [
                  { deliveryId: 'd1', messageRef: MESSAGE_REF },
                  { deliveryId: 'd2', messageRef: MESSAGE_REF }
                ]
              })
            })
          : expect.objectContaining({
              reply: expect.not.objectContaining({ directedSlack: expect.anything() })
            })
      )
    }
  })

  it('acknowledges explicit Slack posts/links to the same opaque thread and rejects missing or other places', () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: acknowledgement checks only host presence, active turn, and cursor epoch.
    setStructuredAgentSessionHost({
      publishedWork: () => ({
        activeTurn: { item: { itemId: 'turn-1' } },
        activeTurnOpener: null,
        promptStandings: { cursor: { epoch: 'e1', sequence: 1 } }
      }),
      deps: { store: { connectorReplies: () => ({ acknowledge: vi.fn(async () => []) }) } }
    } as unknown as NonNullable<Parameters<typeof setStructuredAgentSessionHost>[0]>)

    expect(
      slackActionAcknowledgement('s1', replyTarget(PLACE), 'post', THREAD_REF, {})
    ).toBeDefined()
    expect(
      slackActionAcknowledgement('s1', replyTarget(PLACE), 'post', THREAD_URL, {})
    ).toBeDefined()
    expect(
      slackActionAcknowledgement(
        's1',
        replyTarget(PLACE),
        'post',
        `slack:${TEAM_ID}:${CHANNEL_ID}:1800000000.999999`,
        {}
      )
    ).toBeUndefined()
    expect(
      slackActionAcknowledgement('s1', replyTarget(undefined), 'post', THREAD_REF, {})
    ).toBeUndefined()
  })

  it('resolves wakeReplyPlace for opaque Slack targets with slackPlace and returns null without it', async () => {
    const matchingOrigin = async () => ({ source: 'slack' as const, placeId: CHANNEL_ID })
    const otherOrigin = async () => ({ source: 'slack' as const, placeId: 'C2' })

    await expect(
      wakeReplyPlace('bot1', replyTarget(PLACE), async () => true, matchingOrigin)
    ).resolves.toEqual({ place: 'Slack (#ops)', laterTurn: true })
    await expect(
      wakeReplyPlace('bot1', replyTarget(PLACE), async () => true, otherOrigin)
    ).resolves.toBeNull()
    await expect(
      wakeReplyPlace('bot1', replyTarget(undefined), async () => true, matchingOrigin)
    ).resolves.toBeNull()
  })

  it('resolves item-question origin cards and Slack button presses on opaque links with slackPlace', async () => {
    const withPlace: OriginThread = {
      source: 'slack',
      externalId: OPAQUE.externalId,
      sessionId: 'chat-1',
      paneKey: 'pane-1',
      bot: { kind: 'bot', botId: 'bot1' },
      slackPlace: PLACE
    }
    const withoutPlace: OriginThread = {
      source: 'slack',
      externalId: OPAQUE.externalId,
      sessionId: 'chat-1',
      paneKey: 'pane-1',
      bot: { kind: 'bot', botId: 'bot1' }
    }

    expect(slackChannelThreadPlace(withPlace)).toEqual(PLACE)
    expect(slackChannelThreadPlace(withoutPlace)).toBeNull()
    expect(botItemQuestionThread(withPlace, 'bot1', THREAD_URL)).toBe(withPlace)
    expect(botItemQuestionThread(withPlace, 'bot1', `${THREAD_URL}9`)).toBeNull()
    expect(botItemQuestionThread(withoutPlace, 'bot1', THREAD_URL)).toBeNull()

    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const { uid } = store.add(
      {
        ownerBotId: 'bot1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title: 'Ship PR 2',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'bot1', chatId: 'chat-1' },
      NOW
    )
    store.set(
      uid,
      {
        status: 'needs_you',
        ask: { questions: [{ prompt: 'Ship now?', options: [{ label: 'Ship' }] }] }
      },
      { kind: 'bot', botId: 'bot1', chatId: 'chat-1' },
      NOW
    )
    const askEventId = store.get(uid)!.questionEvent!
    const fullLink: ExternalConversationLink = {
      ...withPlace,
      agent: 'claude',
      createdAt: NOW
    }
    const deps: BotItemAskPressDeps = {
      enabled: true,
      linkOfChat: async () => fullLink,
      viewRows: async (uids) => store.viewRows(uids),
      itemSlackOrigin: async (itemUid) => store.itemSlackOrigin(itemUid),
      ownerCommentByRequest: async (itemUid, requestId) =>
        store.ownerCommentByRequest(itemUid, requestId),
      ownerComment: async (...args) => store.ownerComment(...args),
      bot: () => ({
        slack: null,
        members: [{ source: 'slack', id: 'U_MEMBER', name: 'Sam', workspaceId: TEAM_ID }],
        shares: []
      }),
      hostAccountId: () => 'acct-owner',
      hostId: () => 'host-1',
      changed: vi.fn(),
      sendOwedMail: vi.fn(),
      act: async () => ({ ok: true, value: { ok: true, result: {} } }),
      reply: async () => ({ ok: true, value: {} }),
      cloudFeatures: () => new Set(['actions']),
      signedOut: () => false,
      runningTurn: () => null,
      now: () => NOW + 1_000
    }
    const choice = { postId: botItemQuestionPostId(uid, askEventId), index: 0 }
    const memberAsker: ConnectorAsker = {
      userId: 'U_MEMBER',
      name: 'Sam',
      role: 'member',
      place: { kind: 'public_channel', id: CHANNEL_ID },
      text: 'Ship',
      context: []
    }

    await expect(
      handleBotItemAskPress(deps, {
        botId: 'bot1',
        link: withoutPlace,
        deliveryId: 'd-missing-place',
        choice,
        asker: memberAsker
      })
    ).resolves.toEqual({ outcome: 'refused', reason: 'prompt_unsupported' })

    const linkStore: ExternalConversationLinkStore = {
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getRepos: () => [],
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [{ id: 'workspace', externalConversations: [fullLink] }],
      getFolderWorkspace: (id) =>
        id === 'workspace' ? { id: 'workspace', externalConversations: [fullLink] } : undefined,
      updateFolderWorkspace: () => {}
    }
    const pressItemAsk = vi.fn((input: Parameters<typeof handleBotItemAskPress>[1]) =>
      handleBotItemAskPress(deps, input)
    )
    const outcome = await botChatFor(
      linkStore,
      {
        refusal: () => null,
        open: async () => {
          throw new Error('should not open a new chat')
        },
        workLinks: async () => [],
        pressItemAsk
      },
      OPAQUE,
      { kind: 'bot', botId: 'bot1' },
      { deliveryId: 'd-press', choice, asker: memberAsker }
    )
    expect(outcome).toEqual({ outcome: 'refused', reason: 'prompt_unsupported' })
    expect(pressItemAsk).toHaveBeenCalledWith(
      expect.objectContaining({ link: expect.objectContaining({ slackPlace: PLACE }) })
    )
    expect(store.get(uid)?.status).toBe('needs_you')
  })

  it('derives workspaceId via workspaceOfConversation without leaking "trigger"', () => {
    expect(workspaceOfConversation({ ...OPAQUE, slackPlace: PLACE })).toBe(TEAM_ID)
    expect(workspaceOfConversation(OPAQUE)).toBeNull()
    expect(
      workspaceOfConversation({
        source: 'slack',
        externalId: `${TEAM_ID}:${CHANNEL_ID}:${THREAD_TS}:UBOT`
      })
    ).toBe(TEAM_ID)
    expect(workspaceOfConversation({ source: 'github', externalId: 'stablyai/orca:42' })).toBe(
      'stablyai/orca'
    )
    expect(
      workspaceOfConversation({ source: 'linear', externalId: 'trigger:sha256deadbeef' })
    ).toBeNull()
    expect(
      connectorOpenerActsFor({
        key: OPAQUE,
        asker: {
          userId: 'U1',
          role: 'member',
          place: { kind: 'public_channel', id: CHANNEL_ID },
          text: 'hi',
          context: []
        }
      })
    ).toEqual([expect.objectContaining({ kind: 'person', userId: 'U1', workspaceId: null })])
  })

  it('carries slackPlace through readBotTurn and readBotTurnStart into conversation and asker workspaceId', async () => {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    const messageBody: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Check this' }],
      asker: {
        source: 'slack',
        userId: 'U_MEMBER',
        name: 'Sam',
        role: 'member',
        place: { kind: 'public_channel', id: CHANNEL_ID },
        messageRef: MESSAGE_REF
      }
    }
    const items: AgentJournalRenderItem[] = [
      { itemId: 'msg-1', revision: 1, sequence: 1, observedAt: NOW, body: messageBody }
    ]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journalReads only returns the in-memory snapshot for this test.
    setStructuredAgentSessionHost({
      deps: { store: { getConversation: () => null, listConversations: () => [] } },
      journalReads: async () => ({
        promptItem: async () => items[0] ?? null,
        operationWindow: async () => ({ snapshot: { items, submissions: [] }, complete: true })
      })
    } as unknown as NonNullable<Parameters<typeof setStructuredAgentSessionHost>[0]>)

    let currentTarget = replyTarget(PLACE)
    let currentDb = db
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readBotTurn/readBotTurnStart read only these runtime members.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      getOrchestrationDb: () => currentDb,
      getExistingOrchestrationDb: () => currentDb,
      getExternalConversationSeam: () => ({ replyTarget: () => currentTarget }),
      bots: { list: () => [] }
    } as unknown as OrcaRuntimeService

    const withPlace = await readBotTurn(runtime, db, 'session-1')
    expect(withPlace.conversation).toEqual({ ...OPAQUE, slackPlace: PLACE })
    expect(withPlace.turn.askers).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'U_MEMBER', workspaceId: TEAM_ID })
    ])
    const startWithPlace = await readBotTurnStart(runtime, db, 'session-1', 'session-1')
    expect(startWithPlace.actsFor).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'U_MEMBER', workspaceId: TEAM_ID })
    ])

    const dbMissing = new OrchestrationDb(':memory:')
    dbs.push(dbMissing)
    currentTarget = replyTarget(undefined)
    currentDb = dbMissing
    const withoutPlace = await readBotTurn(runtime, dbMissing, 'session-2')
    expect(withoutPlace.conversation).toEqual(OPAQUE)
    expect(withoutPlace.turn.askers).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'U_MEMBER', workspaceId: null })
    ])
    const startWithoutPlace = await readBotTurnStart(runtime, dbMissing, 'session-2', 'session-2')
    expect(startWithoutPlace.actsFor).toEqual([
      expect.objectContaining({ kind: 'person', userId: 'U_MEMBER', workspaceId: null })
    ])
  })

  it('uses slackPlace.teamId for default slack find --search and refuses opaque threads without slackPlace', async () => {
    const calls: unknown[] = []
    let currentTarget = replyTarget(PLACE)
    const runtime = {
      getRuntimeId: () => 'test-runtime',
      bots: {
        enabled: () => true,
        list: () => [{ id: 'bot1', name: 'Review', folderWorkspaceId: 'workspace' }]
      },
      lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
      servesWithoutWindow: () => false,
      getConnectorCloud: () => ({
        cloudFeatures: () => new Set(['actions', 'find.search']),
        status: () => 'ready',
        call: async (_path: string, body: unknown) => {
          calls.push(body)
          return { ok: true, value: { ok: true, result: { items: [] } } }
        }
      }),
      getExternalConversationSeam: () => ({ replyTarget: () => currentTarget })
    }
    const turn = {
      rootItemId: 'm1',
      askers: [{ kind: 'owner' as const }],
      askedBy: [{ kind: 'owner' as const }],
      request: 'search',
      actingOnRequestId: null,
      requestIds: [],
      wokenAt: null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the workspace lookup for botOfSession is used.
    setStructuredAgentSessionHost({
      deps: {
        store: {
          getConversation: () => ({ location: { workspaceId: folderWorkspaceKey('workspace') } })
        }
      }
    } as unknown as NonNullable<Parameters<typeof setStructuredAgentSessionHost>[0]>)

    await actAsBot(
      { sessionId: 'session-1', verb: 'find', args: { search: { text: 'deploy' } } },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime fixture for actAsBot search path.
      { runtime } as unknown as Parameters<typeof actAsBot>[1],
      turn
    )
    expect(calls[0]).toMatchObject({ verb: 'find', ref: `slack:${TEAM_ID}:workspace` })

    currentTarget = replyTarget(undefined)
    await expect(
      actAsBot(
        { sessionId: 'session-1', verb: 'find', args: { search: { text: 'deploy' } } },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal runtime fixture for actAsBot search path.
        { runtime } as unknown as Parameters<typeof actAsBot>[1],
        turn
      )
    ).rejects.toMatchObject({
      code: 'connector_invalid_request'
    } satisfies Partial<ConnectorActError>)
    expect(calls).toHaveLength(1)
  })

  it('derives handoff answer refs and waking react refs from slackPlace on opaque threads', () => {
    const baseRecord: Omit<BotRequestRecord, 'conversation'> = {
      fromBotId: 'bot1',
      fromBotName: 'Alpha',
      toBotId: 'bot2',
      toBotName: 'Beta',
      purpose: 'handoff',
      depth: 1,
      askers: [
        {
          kind: 'person',
          source: 'slack',
          userId: 'U1',
          workspaceId: TEAM_ID,
          role: 'member',
          placeKind: 'public_channel'
        }
      ],
      request: 'check it'
    }

    expect(
      botRequestAnswerRef({ ...baseRecord, conversation: { ...OPAQUE, slackPlace: PLACE } })
    ).toBe(THREAD_REF)
    expect(botRequestAnswerRef({ ...baseRecord, conversation: OPAQUE })).toBeNull()
    expect(
      botRequestAnswerRef({
        ...baseRecord,
        conversation: {
          ...OPAQUE,
          slackPlace: { teamId: TEAM_ID, channelId: 'D1', threadTs: null }
        }
      })
    ).toBeNull()

    const woken = { source: 'slack' as const, placeId: CHANNEL_ID }
    expect(wakingMessageRef(woken, { ...OPAQUE, slackPlace: PLACE })).toBe(
      `${THREAD_REF}:${THREAD_TS}`
    )
    expect(wakingMessageRef(woken, OPAQUE)).toBeNull()
    expect(
      wakingMessageRef(woken, { source: 'slack', externalId: `${TEAM_ID}:D1:D1:UBOT` })
    ).toBeNull()
  })
})
