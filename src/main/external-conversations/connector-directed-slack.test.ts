import { describe, expect, it, vi } from 'vitest'
import {
  connectorDeliveryUnits,
  dispatchBatch
} from '../connector-cloud/connector-delivery-batches'
import { dispatchDelivery } from '../connector-cloud/connector-deliveries'
import { fakeMachine, fakeSeam } from '../connector-cloud/fake-connector-seam.test-fixture'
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
import { actAsBot } from '../runtime/rpc/methods/connectors/connector-act'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { connectorReplyTurnStamps } from '#shared/agent-session/journal/journal-connector-reply-turn'
import { structuredAgentSessionTurnReply } from '#shared/agent-session/requests/structured-agent-session-turn-reply'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { updateJournalConnectorAcknowledgement } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { deliverToChat } from './external-conversation-chat-send'
import type { ConversationChat } from './external-conversation-chat'
import type { ExternalConversationSeam } from './external-conversation-seam'
import type { EndedTurnReplies } from './external-conversation-reply-fill'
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
import { noClientBrowserPages } from '../runtime/rpc/testing/no-client-browser-pages.test-fixtures'

installReplyMatrix()

const ACCOUNT = 'account-a'
const CHANNEL = 'T1:C1:1800000000.000001:UBOT'
const DM = 'T1:D1:D1:UBOT'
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
    const chat = {
      deps: { store: { getConversation: () => ({ currentFence: 1 }) } },
      conversation: async () => ({ journal: { queuedMessages: { returned: async () => [] } } }),
      send: async (_c: unknown, command: Parameters<ConversationChat['send']>[1]) => {
        await command.beforeRun?.()
        admit(p.db, id, command.body)
        return {
          ok: true as const,
          replayed: false,
          fence: 1,
          cursor: { epoch: target.epoch, sequence: 1 },
          value: { clientMessageId: id, submission: submissionOf(id) }
        }
      }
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
        dispatchBatch(seam, host, machine, unit.batch, () => 60_000, ACCOUNT).map((d) => d.done)
      )
    }
  }
}

function installBotRuntime(
  p: ReturnType<typeof start>,
  opener: ReturnType<ReturnType<typeof start>['message']>,
  cloud: unknown
) {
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
  return {
    parts: {
      bots: {
        lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
        getConnectorCloud: () => cloud,
        getExternalConversationSeam: () => ({
          replyTarget: () => ({
            key: { source: 'slack', externalId: CHANNEL },
            turnId: NOW,
            worktreeId: folderWorkspaceKey('workspace'),
            bot: { kind: 'bot' as const, botId: 'bot' },
            place: 'Slack'
          })
        }),
        records: {
          departures: { leaving: () => new Set() },
          enabled: () => true,
          list: () => [{ id: 'bot', name: 'Review', folderWorkspaceId: 'workspace' }]
        }
      },
      host: {
        getRuntimeId: () => 'test-runtime',
        servesWithoutWindow: () => false
      },
      browser: noClientBrowserPages
    }
  }
}

function liveEnd(
  p: ReturnType<typeof start>,
  openerId: string,
  turnItemId: string,
  fields: Partial<EndedTurnReplies> = {},
  fillTurn = p.fillTurn
) {
  const opener = p.message(openerId)
  const stamps = connectorReplyTurnStamps({ items: p.items(), submissions: [] }, opener, turnItemId)
  const { prose, botProse, toolsRan } = structuredAgentSessionTurnReply(p.items(), turnItemId)
  return fillTurn({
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
    expect(recovered.outcomes().ask).toEqual({ outcome: 'no_answer', head: 'ask', toolsRan: true })
  })

  it.each(['reaction', 'attachment', 'aborted', 'removed'] as const)(
    'settles explicit actions by actual Slack delivery evidence (%s)',
    async (action) => {
      const p = start({ bot: true })
      await ingress(p).send(request('ask', CHANNEL, 'member', { mentioned: true }))
      const opener = p.message('ask')
      const controller = new AbortController()
      const cloud = Object.assign(
        new ConnectorAccountTransport(
          'https://connector.test',
          async () => {
            if (action === 'aborted') {
              controller.abort()
            }
            return { ok: true, value: { connectorToken: 'fixture', expiresAt: 4_102_444_800_000 } }
          },
          async (_input, options) => {
            options?.signal?.throwIfAborted()
            const verb = action === 'attachment' ? 'reply' : 'react'
            return Response.json({ ok: true, result: { v: 1, source: 'slack', verb } })
          }
        ),
        { cloudFeatures: () => new Set(['actions']), status: () => 'ready' }
      )
      const context = { signal: controller.signal, runtime: installBotRuntime(p, opener, cloud) }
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
      restarted.show([opener, ...restarted.turn('turn', 'ask', 'completed', 'NO_REPLY')])
      await restarted.recovery.boot()
      expect(restarted.outcomes().ask).toEqual({
        outcome: action === 'aborted' || action === 'removed' ? 'no_answer' : 'quiet',
        head: 'ask'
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
      const runtime = installBotRuntime(p, opener, {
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
      expect(restarted.outcomes().ask).toEqual({ outcome, head: 'ask' })
      expect(seen).toEqual(calls)
    }
  )
})
