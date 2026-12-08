import { describe, expect, it, vi } from 'vitest'
import {
  connectorDeliveryUnits,
  dispatchBatch
} from '../connector-cloud/connector-delivery-batches'
import { dispatchDelivery } from '../connector-cloud/connector-deliveries'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
import { replyEventsOf } from '../connector-cloud/connector-reply-outbox'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import {
  ConnectorAccountTransport,
  type ConnectorToken
} from '../connector-cloud/connector-transport'
import type { ConnectorResult } from '../connector-cloud/connector-cloud-request'
import type { ConnectorTransport } from '../connector-cloud/connector-machine'
import { postConnectorReply, type ConnectorReplyBody } from '../connector-cloud/connector-replies'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { CONNECTOR_METHODS } from '../runtime/rpc/methods/connectors/connector'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { actAsBot } from '../runtime/rpc/methods/connector-act'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { connectorReplyTurnStamps } from '../../shared/agent-session/journal/journal-connector-reply-turn'
import { structuredAgentSessionTurnReply } from '../../shared/agent-session/requests/structured-agent-session-turn-reply'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  readJournalConnectorReplies,
  updateJournalConnectorAcknowledgement
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import {
  fillJournalConnectorReplies,
  repointJournalConnectorClaim
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import { deliverToChat } from './external-conversation-chat-send'
import type { ConversationChat } from './external-conversation-chat'
import type { ExternalConversationSeam } from './external-conversation-seam'
import { conversationReplyFill, type EndedTurnReplies } from './external-conversation-reply-fill'
import { emptyRetrySend } from './external-conversation-reply-empty-retry'
import { retryAskerOf } from './external-conversation-turn-ends'
import {
  NOW,
  admit,
  installReplyMatrix,
  start,
  submissionOf,
  target
} from './connector-reply-matrix.test-fixture'

installReplyMatrix()

const ACCOUNT = 'account-a'
const CHANNEL = 'T1:C1:1800000000.000001:UBOT'
const DM = 'T1:D1:D1:UBOT'
const DM_THREAD = 'T1:D1:1800000000.000001:UBOT'
const REF = 'slack:T1:C1:1800000000.000001:1800000000.000002'

function request(
  deliveryId: string,
  externalId: string = CHANNEL,
  role: 'owner' | 'member' = 'member',
  flags: Record<string, unknown> = {},
  author: Record<string, unknown> = {}
) {
  const channel = externalId.split(':')[1]!
  return {
    kind: 'send',
    seq: 1,
    deliveryId,
    conversation: { source: 'slack', externalId },
    expiresAt: NOW + 60_000,
    text: 'Check the build',
    asker: {
      userId: 'U1',
      role,
      place: { kind: channel === 'D1' ? 'direct_message' : 'public_channel', id: channel },
      text: 'Check the build',
      context: [],
      messageRef: REF.replace(':C1:', `:${channel}:`),
      ...author
    },
    ...flags
  }
}

function ingress(p: ReturnType<typeof start>) {
  const fake = fakeSeam()
  const machine = fakeMachine(() => fake)
  const host = machine.conversationHost()
  const send: ExternalConversationSeam['send'] = async (_host, key, id, delivery) => {
    const link: ExternalConversationLink = {
      ...key,
      sessionId: target.sessionId,
      paneKey: 'pane',
      agent: 'claude',
      bot: { kind: 'bot', botId: 'bot' },
      createdAt: NOW
    }
    const sendToProvider: ConversationChat['send'] = async (_caller, command) => {
      await command.beforeRun?.()
      admit(p.db, id, command.body)
      return {
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: target.epoch, sequence: 1 },
        value: { clientMessageId: id, submission: submissionOf(id) }
      }
    }
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
      send: sendToProvider
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provider transport is the only stub.
    return deliverToChat(chat as unknown as ConversationChat, link, {
      ...delivery,
      deliveryId: id,
      signal: AbortSignal.timeout(30_000)
    })
  }
  const seam = Object.assign(fake.seam, { send })
  return {
    send: async (raw: ReturnType<typeof request>) =>
      dispatchDelivery(seam, host, machine, raw, () => 60_000, [], ACCOUNT)?.done,
    batch: async (raws: ReturnType<typeof request>[]) => {
      const unit = connectorDeliveryUnits(raws, () => false)[0]
      if (!unit || !('batch' in unit)) {
        throw new Error('expected a Slack delivery batch')
      }
      return Promise.all(
        dispatchBatch(seam, host, machine, unit.batch, () => 60_000, ACCOUNT).map(
          ({ done }) => done
        )
      )
    }
  }
}

function liveEnd(
  p: ReturnType<typeof start>,
  openerId: string,
  turnItemId: string,
  fields: Partial<EndedTurnReplies> = {}
) {
  const opener = p.message(openerId)
  const stamps = connectorReplyTurnStamps({ items: p.items(), submissions: [] }, opener, turnItemId)
  const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(p.items(), turnItemId)
  return p.fillTurn({
    sessionId: target.sessionId,
    openerItemId: opener.itemId,
    turnItemId,
    stamps,
    ...retryAskerOf(opener.body, stamps),
    bot: true,
    outcome: 'success',
    prose: botProse,
    earlierProse: prose,
    toolsRan,
    links: [],
    turnStartedAt: NOW,
    live: true,
    ...fields
  })
}

describe('directed human Slack requests', () => {
  it.each([
    [CHANNEL, 'member', { mentioned: true }, 'NO_REPLY', false],
    [CHANNEL, 'owner', { bareMention: true }, '', false],
    [DM, 'owner', {}, 'NO_REPLY', true],
    [DM, 'member', {}, '', true],
    [DM_THREAD, 'owner', {}, '', true],
    [DM_THREAD, 'member', {}, 'NO_REPLY', false],
    [DM, 'member', {}, 'NO_REPLY', false, ''],
    [DM, 'member', {}, 'NO_REPLY', true, ''],
    [CHANNEL, 'member', { mentioned: true }, '', true, '']
  ] as const)(
    'asks once for %s (%s, %j) and recovers one notice if the retry says %j',
    async (externalId, role, flags, retryProse, toolsRan, initialProse: string = 'NO_REPLY') => {
      const initial = start({
        bot: true,
        retry: {
          send: async (_sessionId, body) => {
            expect(body.blocks).toEqual([
              expect.objectContaining({
                type: 'text',
                text: expect.stringContaining('Do not use tools, repeat any work, start a worker')
              })
            ])
            admit(initial.db, 'retry', body)
            return 'accepted'
          }
        }
      })
      await expect(
        ingress(initial).send(request('request', externalId, role, flags))
      ).resolves.toMatchObject({ outcome: 'accepted' })
      initial.show([
        initial.message('request'),
        ...initial.turn('initial', 'request', 'completed', initialProse)
      ])
      await liveEnd(initial, 'request', 'initial', { toolsRan })
      expect(initial.outcomes()).toEqual({ request: { outcome: null } })
      const restarted = start({ bot: true })
      restarted.show([
        ...initial.items(),
        restarted.message('retry'),
        ...restarted.turn('retry-turn', 'retry', 'completed', retryProse)
      ])
      await restarted.recovery.boot()
      const rows = await restarted.journal.readOwed(ACCOUNT, null, 5)
      const events = replyEventsOf(
        rows.flatMap((row) => (row.fill ? [{ ...row, fill: row.fill }] : []))
      )
      expect(events).toMatchObject([
        {
          kind: 'reply',
          outcome: 'no_answer',
          answerDeliveryId: 'request',
          deliveryIds: ['request']
        }
      ])
      expect(events[0]?.toolsRan).toBe(toolsRan || undefined)
      expect(outcomeSentence('no_answer', 'test', events[0]?.toolsRan)).toBe(
        `I finished without writing a reply. Ask again if you still need one.${toolsRan ? ' I may have already taken some actions, so check before asking again.' : ''}`
      )
    }
  )

  it('keeps individual batch facts and keys one notice to the original request group', async () => {
    const p = start({ bot: true })
    await ingress(p).batch([
      request('ordinary'),
      request('tagged', CHANNEL, 'member', { mentioned: true })
    ])
    const pending = await p.journal.read()
    expect(pending.map(({ deliveryId, directedSlack }) => [deliveryId, directedSlack])).toEqual([
      ['ordinary', undefined],
      ['tagged', true]
    ])
    p.show([p.message('ordinary'), ...p.turn('turn', 'ordinary', 'completed', 'NO_REPLY')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      ordinary: { outcome: 'no_answer', head: 'ordinary' },
      tagged: { outcome: 'no_answer', head: 'ordinary' }
    })
  })

  it.each(['none', 'current', 'upgraded', 'upgraded-handed', 'rehanded', 'nested-card'] as const)(
    'settles a steered mention under its original answer key (reacted: %s)',
    async (reaction) => {
      const reacted = reaction !== 'none'
      const p = start({ bot: true })
      const input = ingress(p)
      await input.send(request('ordinary'))
      await input.send(request('tagged', CHANNEL, 'member', { mentioned: true }))
      if (reacted) {
        const sent =
          reaction === 'nested-card'
            ? 'third-send'
            : reaction === 'rehanded' || reaction === 'upgraded-handed'
              ? 'second-send'
              : 'tagged'
        if (reaction === 'upgraded' || reaction === 'upgraded-handed') {
          p.db.prepare('UPDATE journal_connector_replies SET ack_message_id=NULL').run()
        }
        if (reaction === 'rehanded') {
          // The first handover was refused and the card returned; the second one was steered.
          repointJournalConnectorClaim(p.db, target, 'tagged', 'first-send')
          repointJournalConnectorClaim(p.db, target, 'tagged', sent)
        }
        if (reaction === 'nested-card') {
          repointJournalConnectorClaim(p.db, target, 'tagged', 'card-2')
          repointJournalConnectorClaim(p.db, target, 'card-2', sent)
        }
        p.db
          .prepare(`UPDATE journal_submission_attempts
        SET steer_turn_item_id='turn', message_id=?, admission_family_id='tagged'
        WHERE session_id=? AND epoch=? AND message_id='tagged' AND current=1`)
          .run(sent, target.sessionId, target.epoch)
        updateJournalConnectorAcknowledgement(p.db, {
          ...target,
          externalId: CHANNEL,
          openerKeys: [],
          turnItemId: 'turn',
          messageRef: REF
        })
      }
      p.show(
        [
          p.message('ordinary'),
          p.message('tagged'),
          ...p.turn('turn', 'ordinary', 'completed', 'NO_REPLY')
        ],
        [submissionOf('tagged', { answeredInTurn: { turnItemId: 'turn', via: 'steer' } })]
      )
      await p.recovery.boot()
      const answer = { outcome: reacted ? 'quiet' : 'no_answer', head: 'ordinary' }
      expect(p.outcomes()).toEqual({ ordinary: answer, tagged: answer })
    }
  )

  it('settles the original request if newer work wins the retry admission', async () => {
    const send = emptyRetrySend(
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only reads published work.
        ({
          deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
          publishedWork: () => ({ actionablePrompts: [], latestTurn: { itemId: 'newer' } })
        }) as never,
      new AbortController().signal
    )
    const p = start({ bot: true, retry: { send } })
    await ingress(p).send(request('ask', DM))
    p.show([p.message('ask'), ...p.turn('turn', 'ask', 'completed', 'NO_REPLY')])
    await liveEnd(p, 'ask', 'turn', { toolsRan: true })
    const recovered = start({ bot: true })
    recovered.show(p.items())
    await recovered.recovery.boot()
    expect(recovered.outcomes()).toEqual({
      ask: { outcome: 'no_answer', head: 'ask', toolsRan: true }
    })
  })

  it.each([
    { prose: 'The build passed.\nNO_REPLY', left: false, outcome: 'answered' },
    { prose: 'NO_REPLY', left: true, outcome: 'quiet' }
  ])('keeps a final answer or successful leave ($outcome)', async ({ prose, left, outcome }) => {
    const p = start({ bot: true })
    await ingress(p).send(request('ask', CHANNEL, 'member', { mentioned: true }))
    p.show([p.message('ask'), ...p.turn('turn', 'ask', 'completed', prose)])
    await liveEnd(p, 'ask', 'turn', left ? { left: true } : {})
    expect(p.outcomes()).toEqual({
      ask: {
        outcome,
        head: 'ask',
        ...(outcome === 'answered' ? { prose: 'The build passed.' } : {})
      }
    })
  })

  it.each(['reaction', 'text', 'other-message', 'refused', 'wrong-epoch'] as const)(
    'recovers after %s with no duplicate acknowledgement',
    async (action) => {
      const p = start({ bot: true })
      await ingress(p).send(request('ask', CHANNEL, 'member', { mentioned: true }))
      const evidence = {
        ...target,
        externalId: CHANNEL,
        turnItemId: 'turn',
        openerKeys: [{ account: ACCOUNT, deliveryId: 'ask' }],
        ...(action === 'wrong-epoch' ? { epoch: 'previous-epoch' } : {}),
        ...(action === 'reaction' ? { messageRef: REF } : {}),
        ...(action === 'other-message' ? { messageRef: 'slack:T1:C1:1.1:1.2' } : {})
      }
      const recorded = updateJournalConnectorAcknowledgement(p.db, evidence)
      if (action === 'refused') {
        updateJournalConnectorAcknowledgement(p.db, { ...target, refused: recorded })
      }
      const restarted = start({ bot: true })
      restarted.show([
        restarted.message('ask'),
        ...restarted.turn('turn', 'ask', 'completed', 'NO_REPLY')
      ])
      await restarted.recovery.boot()
      expect(restarted.outcomes()).toEqual({
        ask: {
          outcome: action === 'reaction' || action === 'text' ? 'quiet' : 'no_answer',
          head: 'ask'
        }
      })
    }
  )

  it.each(['reaction', 'attachment', 'aborted', 'removed'] as const)(
    'settles explicit actions by actual Slack delivery evidence (%s)',
    async (action) => {
      const p = start({ bot: true })
      await ingress(p).send(request('ask', CHANNEL, 'member', { mentioned: true }))
      const bot = { kind: 'bot' as const, botId: 'bot' }
      const turnItemId = 'turn'
      const opener = p.message('ask')
      const record = async (
        evidence: Parameters<typeof updateJournalConnectorAcknowledgement>[1]
      ) => updateJournalConnectorAcknowledgement(p.db, evidence)
      const controller = new AbortController()
      const cloud = Object.assign(
        new ConnectorAccountTransport(
          'https://connector.test',
          async () => {
            if (action === 'aborted') {
              controller.abort()
            }
            return {
              ok: true,
              value: { connectorToken: 'fixture', expiresAt: 4_102_444_800_000 }
            }
          },
          async (_input, options) => {
            options?.signal?.throwIfAborted()
            return Response.json({
              ok: true,
              result: { v: 1, source: 'slack', verb: action === 'attachment' ? 'reply' : 'react' }
            })
          }
        ),
        { cloudFeatures: () => new Set(['actions']), status: () => 'ready' }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this chat's published turn and journal are in play.
      setStructuredAgentSessionHost({
        publishedWork: () => ({
          activeTurn: { item: { itemId: turnItemId } },
          activeTurnOpener: opener,
          promptStandings: { cursor: { epoch: target.epoch, sequence: 1 } }
        }),
        deps: {
          store: {
            getConversation: () => ({ location: { workspaceId: folderWorkspaceKey('workspace') } }),
            connectorReplies: () => ({ acknowledge: record })
          }
        }
      } as unknown as NonNullable<Parameters<typeof setStructuredAgentSessionHost>[0]>)
      const context = {
        signal: controller.signal,
        runtime: {
          bots: {
            enabled: () => true,
            list: () => [{ id: 'bot', name: 'Review', folderWorkspaceId: 'workspace' }]
          },
          lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
          servesWithoutWindow: () => false,
          getConnectorCloud: () => cloud,
          getExternalConversationSeam: () => ({
            replyTarget: () => ({
              key: { source: 'slack', externalId: CHANNEL },
              turnId: NOW,
              bot,
              place: 'Slack'
            })
          })
        }
      }
      const input =
        action === 'attachment'
          ? {
              verb: 'attach' as const,
              ref: 'slack:T1:C1:1800000000.000001',
              args: { file: { name: 'check.txt', data: 'b2s=' } }
            }
          : {
              verb: 'react' as const,
              ref: REF,
              args:
                action === 'removed'
                  ? { emoji: 'thumbsup', remove: true as const }
                  : { emoji: 'thumbsup' }
            }
      try {
        const acted = actAsBot(
          { ...input, sessionId: target.sessionId },
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime supplies the bot and fixture cloud only.
          context as unknown as Parameters<typeof actAsBot>[1]
        )
        await (action === 'aborted'
          ? expect(acted).rejects.toMatchObject({ code: 'connector_unavailable' })
          : expect(acted).resolves.toMatchObject({ ok: true }))
      } finally {
        setStructuredAgentSessionHost(null)
      }
      const restarted = start({ bot: true })
      restarted.show([opener, ...restarted.turn(turnItemId, 'ask', 'completed', 'NO_REPLY')])
      await restarted.recovery.boot()
      expect(restarted.outcomes()).toEqual({
        ask: {
          outcome: action === 'aborted' || action === 'removed' ? 'no_answer' : 'quiet',
          head: 'ask'
        }
      })
    }
  )

  it.each([
    ['stopped', 'no_answer', { replies: 1, mints: 0, posts: 0 }],
    ['lost', 'quiet', { replies: 1, mints: 1, posts: 1 }],
    ['renewal-refused', 'no_answer', { replies: 1, mints: 3, posts: 2 }],
    ['renewal-failed', 'no_answer', { replies: 1, mints: 4, posts: 1 }]
  ] as const)(
    'keeps a reply acknowledgement only if the reply may have reached Slack (%s)',
    async (action, outcome, calls) => {
      const p = start({ bot: true })
      await ingress(p).send(request('ask', CHANNEL, 'member', { mentioned: true }))
      const opener = p.message('ask')
      const stopped = new AbortController()
      if (action === 'stopped') {
        stopped.abort()
      }
      const seen = { replies: 0, mints: 0, posts: 0 }
      const transport = new ConnectorAccountTransport(
        'https://connector.test',
        async (): Promise<ConnectorResult<ConnectorToken>> => {
          seen.mints++
          // After the reply's 401 the renewal fails: once before a refused retry, or every time.
          return seen.mints > 1 &&
            (action === 'renewal-failed' || (action === 'renewal-refused' && seen.mints === 2))
            ? { ok: false, status: 500, error: null, retryAfterMs: null }
            : { ok: true, value: { connectorToken: 'fixture', expiresAt: 4_102_444_800_000 } }
        },
        async (_input, init) => {
          // A real fetch on an aborted signal never leaves the machine.
          init?.signal?.throwIfAborted()
          seen.posts++
          if (action === 'renewal-refused' || action === 'renewal-failed') {
            return Response.json({ error: 'forbidden' }, { status: seen.posts === 1 ? 401 : 403 })
          }
          // The client stops while the post is on the wire: it may have reached Slack.
          stopped.abort()
          throw new TypeError('network lost')
        }
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only this chat's published turn and journal are in play.
      setStructuredAgentSessionHost({
        publishedWork: () => ({
          activeTurn: { item: { itemId: 'turn' } },
          activeTurnOpener: opener,
          promptStandings: { cursor: { epoch: target.epoch, sequence: 1 } }
        }),
        deps: {
          store: {
            getConversation: () => ({ location: { workspaceId: folderWorkspaceKey('workspace') } }),
            connectorReplies: () => ({
              acknowledge: async (
                evidence: Parameters<typeof updateJournalConnectorAcknowledgement>[1]
              ) => updateJournalConnectorAcknowledgement(p.db, evidence)
            })
          }
        }
      } as unknown as NonNullable<Parameters<typeof setStructuredAgentSessionHost>[0]>)
      const runtime = {
        getRuntimeId: () => 'test-runtime',
        bots: {
          enabled: () => true,
          list: () => [{ id: 'bot', name: 'Review', folderWorkspaceId: 'workspace' }]
        },
        getExternalConversationSeam: () => ({
          replyTarget: () => ({
            key: { source: 'slack', externalId: CHANNEL },
            turnId: NOW,
            worktreeId: folderWorkspaceKey('workspace'),
            bot: { kind: 'bot', botId: 'bot' },
            place: 'Slack'
          })
        }),
        getConnectorCloud: () => ({
          cloudFeatures: () => new Set(),
          reply: (
            body: ConnectorReplyBody,
            proceed?: () => boolean,
            observe?: (sent: ConnectorTransport) => ConnectorTransport
          ) => {
            seen.replies++
            return postConnectorReply(
              observe ? observe(transport) : transport,
              body,
              stopped.signal,
              () => 0,
              proceed
            )
          }
        })
      }
      try {
        const dispatcher = new RpcDispatcher({
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: provides the reply route's bot, conversation and cloud seams.
          runtime: runtime as unknown as OrcaRuntimeService,
          methods: CONNECTOR_METHODS
        })
        const replied = dispatcher.dispatch({
          id: 'reply',
          authToken: 'test-token',
          method: 'connector.reply',
          params: { sessionId: target.sessionId, replyId: 'reply', text: 'On it.' }
        })
        // Past the one backoff after the failed renewal.
        await vi.advanceTimersByTimeAsync(5_000)
        await expect(replied).resolves.toMatchObject({ ok: false })
      } finally {
        setStructuredAgentSessionHost(null)
      }
      const restarted = start({ bot: true })
      restarted.show([opener, ...restarted.turn('turn', 'ask', 'completed', 'NO_REPLY')])
      await restarted.recovery.boot()
      expect(restarted.outcomes()).toEqual({
        ask: { outcome, head: 'ask' }
      })
      expect(seen).toEqual(calls)
    }
  )

  it.each(['none', 'before-fill', 'after-fill'] as const)(
    'keeps the notice owed when an acknowledgement is released (%s)',
    async (release) => {
      const p = start({ bot: true })
      await ingress(p).send(request('ask', CHANNEL, 'member', { mentioned: true }))
      const keys = updateJournalConnectorAcknowledgement(p.db, {
        ...target,
        externalId: CHANNEL,
        turnItemId: 'turn',
        openerKeys: [{ account: ACCOUNT, deliveryId: 'ask' }]
      })
      if (release === 'before-fill') {
        updateJournalConnectorAcknowledgement(p.db, { ...target, refused: keys })
      }
      fillJournalConnectorReplies(
        p.db,
        [
          {
            account: ACCOUNT,
            deliveryId: 'ask',
            outcome: 'quiet',
            answerDeliveryId: 'ask',
            toolsRan: true,
            acknowledged: true
          }
        ],
        NOW
      )
      if (release === 'after-fill') {
        updateJournalConnectorAcknowledgement(p.db, { ...target, refused: keys })
      }
      expect(p.outcomes()).toEqual({
        ask:
          release === 'none'
            ? { outcome: 'quiet', head: 'ask' }
            : { outcome: 'no_answer', head: 'ask', toolsRan: true }
      })
    }
  )

  it.each([
    ['Started a worker to check the build.', false],
    ['NO_REPLY', true]
  ] as const)(
    'keeps pre-tool prose when an acting turn wrote words before its last tool, and retries when pre-tool prose was quiet (%j)',
    async (earlierProse, retried) => {
      let asks = 0
      const p = start({
        bot: true,
        retry: {
          send: async () => {
            asks += 1
            return 'accepted'
          }
        }
      })
      await ingress(p).send(request('ask', DM, 'member'))
      p.show([p.message('ask'), ...p.turn('turn', 'ask', 'completed', '')])
      await liveEnd(p, 'ask', 'turn', { toolsRan: true, prose: '', earlierProse })
      expect(asks).toBe(retried ? 1 : 0)
      expect(p.outcomes()).toEqual(
        retried
          ? { ask: { outcome: null } }
          : { ask: { outcome: 'answered', prose: earlierProse, head: 'ask' } }
      )
    }
  )

  it('reads only the stamped delivery keys during fill instead of unrelated unsent backlog prose', async () => {
    const p = start({ bot: true })
    const backlogProse = 'x'.repeat(16 * 1024)
    const insert = p.db.prepare(`INSERT INTO journal_connector_replies
      (account,delivery_id,source,external_id,session_id,epoch,message_id,queued,outcome,answer_delivery_id,prose,filled_at)
      VALUES(?,?,'slack',?,?,?,?,'0','answered',?,?,?)`)
    for (let i = 0; i < 100; i += 1) {
      insert.run(
        ACCOUNT,
        `old-${i}`,
        CHANNEL,
        target.sessionId,
        target.epoch,
        `old-msg-${i}`,
        `old-${i}`,
        backlogProse,
        NOW - 1000 + i
      )
    }
    await ingress(p).send(request('ask', DM, 'member'))
    p.show([p.message('ask'), ...p.turn('turn', 'ask', 'completed', 'Started working on it.')])
    const reads: number[] = []
    const fill = conversationReplyFill(
      () => ({
        ...p.journal,
        read: async (sessionId, options) => {
          const rows = readJournalConnectorReplies(p.db, sessionId, options)
          reads.push(rows.length)
          return rows
        }
      }),
      () => {}
    )
    const opener = p.message('ask')
    const stamps = connectorReplyTurnStamps({ items: p.items(), submissions: [] }, opener, 'turn')
    await fill({
      sessionId: target.sessionId,
      openerItemId: opener.itemId,
      turnItemId: 'turn',
      stamps,
      bot: true,
      outcome: 'success',
      prose: 'Started working on it.',
      toolsRan: true,
      links: [],
      turnStartedAt: NOW,
      live: true
    })
    expect(reads).toEqual([1])
    expect(
      readJournalConnectorReplies(p.db, target.sessionId, { unfilledOnly: true })
    ).toHaveLength(0)
    expect(p.outcomes().ask).toEqual({
      outcome: 'answered',
      prose: 'Started working on it.',
      head: 'ask'
    })
    const pkPlan = p.db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM journal_connector_replies WHERE account=? AND delivery_id=? AND session_id=? AND sent_at IS NULL'
      )
      .all(ACCOUNT, 'ask', target.sessionId)
      .map((row) => String(row.detail))
    expect(pkPlan.some((line) => line.includes('PRIMARY KEY'))).toBe(true)
    const openPlan = p.db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM journal_connector_replies WHERE session_id=? AND outcome IS NULL AND sent_at IS NULL'
      )
      .all(target.sessionId)
      .map((row) => String(row.detail))
    expect(openPlan.some((line) => line.includes('journal_connector_replies_open'))).toBe(true)
  })

  it.each([
    ['plain reply', {}, {}],
    ['app mention', { mentioned: true }, { app: true }],
    ['relayed mention', { mentioned: true }, { via: { userId: 'UBOT2', name: 'Another bot' } }],
    ['legacy mention', { mentioned: true, asker: undefined }, {}],
    ['resume', { mentioned: true, resume: { turnId: NOW } }, {}]
  ])('preserves quiet for %s', async (_name, flags, author) => {
    const p = start({ bot: true })
    await ingress(p).send(request('ask', CHANNEL, 'member', flags, author))
    p.show([p.message('ask'), ...p.turn('turn', 'ask', 'completed', 'NO_REPLY')])
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({ ask: { outcome: 'quiet', head: 'ask' } })
  })
})
