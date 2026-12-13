import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { Bot } from '../../shared/bot-types'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeDingTalkServer } from './__tests__/fake-dingtalk-server'
import { DingTalkCredentialStore } from './dingtalk-credential-store'
import { buildDingTalkDiagnosticsBundle } from './dingtalk-diagnostics'
import { DingTalkHostService } from './dingtalk-host-service'
import { dingtalkConversationExternalId, dingtalkReplyAccount } from './dingtalk-message-text'
import { DingTalkStateStore } from './dingtalk-state-store'

const CLIENT = 'dingscoute2e00001'
const SECRET = 'sec_scout_e2e_value'
const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const NOW = 1_800_000_000_000
const DM_ID = dingtalkConversationExternalId({
  clientId: CLIENT,
  kind: 'dm',
  staffId: 'staff_owner'
})
const GROUP_ID = dingtalkConversationExternalId({
  clientId: CLIENT,
  kind: 'group',
  openConversationId: 'cidGroup+e2e=='
})

function makeSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: { externalId: string; target: string; prompt: string; role?: string }[] = []
  const rows: JournalConnectorReplyRow[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: implements only what DingTalkBridge calls.
  const seam = {
    watch: (_host: unknown, l: ConversationWatchListener) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `s_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _id: string,
      input: { target: { kind: string }; prompt: string; asker?: { role: string } }
    ) => {
      linked.add(key.externalId)
      starts.push({
        externalId: key.externalId,
        target: input.target.kind,
        prompt: input.prompt,
        role: input.asker?.role
      })
      return { conversation: key, initial: { outcome: 'accepted' as const } }
    },
    send: async () => ({ outcome: 'accepted' as const }),
    answer: async () => ({ outcome: 'accepted' as const }),
    cancel: async () => ({ outcome: 'accepted' as const })
  } as unknown as ExternalConversationSeam
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        const i = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (i !== -1) {
          rows.splice(i, 1)
        }
      }
    }
  }
  return {
    seam,
    journal,
    rows,
    starts,
    emit: (e: ConversationEvent) => listeners.forEach((l) => l(e))
  }
}

function owed(externalId: string, msgId: string): JournalConnectorReplyRow {
  return {
    account: dingtalkReplyAccount(CLIENT),
    deliveryId: msgId,
    conversation: { source: 'dingtalk', externalId },
    sessionId: 's1',
    epoch: 'e1',
    messageId: `m_${msgId}`,
    queued: false
  }
}

function fill(row: JournalConnectorReplyRow, prose: string): void {
  row.fill = {
    outcome: 'answered',
    answerDeliveryId: row.deliveryId,
    prose,
    tookMs: 4_000,
    filledAt: NOW
  }
}

function dm(msgId: string, text: string, staffId = 'staff_owner') {
  return {
    msgId,
    conversationId: `cidDm_${staffId}`,
    conversationType: '1',
    senderStaffId: staffId,
    senderNick: staffId === 'staff_owner' ? 'Maya' : 'Eve',
    chatbotUserId: '$:bot',
    msgtype: 'text',
    text: { content: text },
    createAt: NOW
  }
}

function group(msgId: string, text: string, mentioned: boolean, staffId = 'staff_owner') {
  return {
    msgId,
    conversationId: 'cidGroup+e2e==',
    conversationType: '2',
    conversationTitle: 'Orca test',
    senderStaffId: staffId,
    senderNick: 'Maya',
    chatbotUserId: '$:bot',
    isInAtList: mentioned,
    msgtype: 'text',
    text: { content: mentioned ? `@Scout ${text}` : text },
    createAt: NOW
  }
}

describe('DingTalk connector end-to-end (fake Stream gateway + OpenAPI)', () => {
  const dirs: string[] = []
  const servers: FakeDingTalkServer[] = []
  const services: DingTalkHostService[] = []
  let previous: PropertyDescriptor | undefined

  beforeEach(() => {
    previous = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: () => {
        throw new Error('unused')
      },
      decryptString: () => {
        throw new Error('unused')
      }
    })
  })

  afterEach(async () => {
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previous ?? { value: undefined, writable: true, configurable: true }
    )
    for (const s of services.splice(0)) {
      s.stop()
      await s.stateStore.flush()
    }
    for (const s of servers.splice(0)) {
      await s.close()
    }
    dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }))
  })

  async function boot(
    options: {
      owner?: boolean
      dir?: string
      server?: FakeDingTalkServer
      fixture?: ReturnType<typeof makeSeam>
    } = {}
  ) {
    const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'dingtalk-e2e-'))
    if (!options.dir) {
      dirs.push(dir)
    }
    let server = options.server
    if (!server) {
      server = new FakeDingTalkServer()
      server.registerApp(CLIENT, SECRET)
      await server.start()
      servers.push(server)
    }
    const bots: Bot[] = [
      makeTestBot({
        id: 'bot-scout',
        name: 'Scout',
        members: [{ id: 'staff_member', name: 'Dan', source: 'dingtalk', workspaceId: CLIENT }]
      })
    ]
    const credentialStore = new DingTalkCredentialStore(join(dir, 'apps.enc'))
    if (!(await credentialStore.getApp(CLIENT))) {
      await credentialStore.saveApp({
        clientId: CLIENT,
        clientSecret: SECRET,
        botId: 'bot-scout',
        ...(options.owner === false ? {} : { ownerStaffId: 'staff_owner' })
      })
    }
    const fixture = options.fixture ?? makeSeam()
    const service = new DingTalkHostService({
      userDataPath: dir,
      getBots: () => bots,
      seam: () => fixture.seam,
      host: () => ({}),
      replyJournal: () => fixture.journal,
      credentialStore,
      stateStore: new DingTalkStateStore(join(dir, 'dingtalk-state.json'), {
        persistDebounceMs: 1
      }),
      isEnabled: () => true,
      apiBaseUrl: server.baseUrl,
      now: () => NOW,
      sleep: async () => undefined,
      outboxRetryBaseMs: 10
    })
    services.push(service)
    await service.start()
    await server.waitForClient(CLIENT)
    return { dir, server, service, fixture, credentialStore }
  }

  it('answers a DM and an @mention through the card, ignores the rest, and never duplicates a re-delivery', async () => {
    const { server, service, fixture } = await boot()

    await server.pushMessage(CLIENT, dm('m-dm-1', 'Summarize the deploy'), 'f1')
    // Gateway re-delivery of the same msgId under a new frame id.
    await server.pushMessage(CLIENT, dm('m-dm-1', 'Summarize the deploy'), 'f2')
    await vi.waitFor(() =>
      expect(server.opsAt('/v1.0/card/instances').length).toBeGreaterThanOrEqual(2)
    )
    expect(fixture.starts).toEqual([
      { externalId: DM_ID, target: 'bot-chat', prompt: 'Summarize the deploy', role: 'owner' }
    ])
    expect(server.opsAt('/v1.0/robot/emotion/reply')[0].body).toMatchObject({ openMsgId: 'm-dm-1' })
    const deliver = server.opsAt('/v1.0/card/instances/deliver')[0].body
    expect(deliver).toMatchObject({ openSpaceId: 'dtv1.card//IM_ROBOT.staff_owner' })
    expect(deliver.imRobotOpenDeliverModel).toBeDefined()

    await server.pushMessage(CLIENT, group('m-g-quiet', 'chatter', false))
    await server.pushMessage(CLIENT, group('m-g-1', 'check staging logs', true))
    await server.pushMessage(CLIENT, dm('m-dm-eve', 'let me in', 'staff_outsider'))
    await vi.waitFor(() => expect(fixture.starts).toHaveLength(2))
    expect(fixture.starts[1]).toEqual({
      externalId: GROUP_ID,
      target: 'bot',
      prompt: 'check staging logs',
      role: 'owner'
    })
    // The outsider gets one notice and nothing reaches the agent.
    await vi.waitFor(() =>
      expect(
        server
          .opsAt('/v1.0/robot/oToMessages/batchSend')
          .some((op) => op.body.msgKey === 'sampleText')
      ).toBe(true)
    )

    const row = owed(DM_ID, 'm-dm-1')
    fill(row, '## Deploy\n\nAll **green**.')
    fixture.rows.push(row)
    service.repliesFilled()
    await vi.waitFor(() => expect(fixture.rows).toHaveLength(0))
    const finals = server.opsAt('/v1.0/card/instances').filter((op) => op.method === 'PUT')
    expect(finals.at(-1)?.body).toMatchObject({ cardData: { cardParamMap: { flowStatus: '3' } } })
    expect(JSON.stringify(finals.at(-1)?.body)).toContain('All **green**')
    expect(server.opsAt('/v1.0/card/streaming').some((op) => op.body.isFinalize === true)).toBe(
      true
    )
    // The answer went on the card, not as a second message.
    expect(
      server
        .opsAt('/v1.0/robot/oToMessages/batchSend')
        .filter((op) => op.body.msgKey === 'sampleMarkdown')
    ).toHaveLength(0)
    expect(service.stateStore.listPendingCards(CLIENT, DM_ID)).toHaveLength(0)
  })

  it('falls back to Markdown messages when cards are refused, splitting long answers', async () => {
    const { server, service, fixture } = await boot()
    server.cardsFail = true
    await server.pushMessage(CLIENT, group('m-g-2', 'write the report', true))
    await vi.waitFor(() => expect(fixture.starts).toHaveLength(1))
    await vi.waitFor(() => expect(server.opsAt('/v1.0/card/instances/deliver')).toHaveLength(1))
    const row = owed(GROUP_ID, 'm-g-2')
    fill(row, Array.from({ length: 200 }, (_, i) => `Line ${i} of the long report.`).join('\n'))
    fixture.rows.push(row)
    service.repliesFilled()
    await vi.waitFor(() => expect(fixture.rows).toHaveLength(0))
    const sends = server.opsAt('/v1.0/robot/groupMessages/send')
    expect(sends.length).toBeGreaterThan(1)
    for (const op of sends) {
      expect(op.body).toMatchObject({
        msgKey: 'sampleMarkdown',
        openConversationId: 'cidGroup+e2e=='
      })
      expect(JSON.parse(String(op.body.msgParam)).text.length).toBeLessThanOrEqual(3_500)
    }
  })

  it('answers onto a card still being posted, and resumes split messages when the card is gone', async () => {
    const { server, service, fixture } = await boot()
    // A fast turn: the answer is owed before the card's creation has come back.
    server.cardCreateDelayMs = 150
    await server.pushMessage(CLIENT, dm('m-fast', 'quick one'))
    await vi.waitFor(() => expect(fixture.starts).toHaveLength(1))
    const fast = owed(DM_ID, 'm-fast')
    fill(fast, 'Quick answer.')
    fixture.rows.push(fast)
    service.repliesFilled()
    await vi.waitFor(() => expect(fixture.rows).toHaveLength(0))
    const finals = server.opsAt('/v1.0/card/instances').filter((op) => op.method === 'PUT')
    expect(JSON.stringify(finals.at(-1)?.body)).toContain('Quick answer.')
    expect(server.opsAt('/v1.0/robot/oToMessages/batchSend')).toHaveLength(0)

    // The next card can't be finalized (expired on DingTalk's side): the answer goes as messages,
    // and a send failing halfway resumes without repeating the parts already posted.
    server.cardCreateDelayMs = 0
    await server.pushMessage(CLIENT, dm('m-long', 'long one'))
    await vi.waitFor(() =>
      expect(service.stateStore.listPendingCards(CLIENT, DM_ID)).toHaveLength(1)
    )
    server.cardUpdateStatus = 400
    const long = owed(DM_ID, 'm-long')
    fill(
      long,
      Array.from({ length: 1_200 }, (_, i) => `Paragraph ${i} of a very long answer.`).join('\n')
    )
    fixture.rows.push(long)
    const before = server.opsAt('/v1.0/robot/oToMessages/batchSend').length
    server.failSendNumber = before + 3
    let sendsSoFar = 0
    service.repliesFilled()
    await vi.waitFor(() => {
      sendsSoFar = server.opsAt('/v1.0/robot/oToMessages/batchSend').length - before
      expect(sendsSoFar).toBeGreaterThan(0)
    })
    await vi.waitFor(() => expect(fixture.rows).toHaveLength(0))
    const texts = server
      .opsAt('/v1.0/robot/oToMessages/batchSend')
      .slice(before)
      .map((op) => JSON.parse(String(op.body.msgParam)).text as string)
    expect(new Set(texts).size).toBe(texts.length)
    expect(texts).toHaveLength(8)
    expect(texts.at(-1)).toContain('Open Orca for the full reply')
  })

  it('after a restart mid-turn, drains the owed reply through the OpenAPI and closes the old card', async () => {
    const first = await boot()
    await first.server.pushMessage(CLIENT, dm('m-dm-r', 'long task'))
    await vi.waitFor(() =>
      expect(first.service.stateStore.listPendingCards(CLIENT)).toHaveLength(1)
    )
    await vi.waitFor(() =>
      expect(first.server.opsAt('/v1.0/card/instances').some((op) => op.method === 'PUT')).toBe(
        true
      )
    )
    first.service.stop()
    await first.service.stateStore.flush()
    services.splice(services.indexOf(first.service), 1)

    // The answer is filled while Orca is down; a send failure on the first try is retried.
    const row = owed(DM_ID, 'm-dm-r')
    fill(row, 'Finished after restart.')
    first.fixture.rows.push(row)
    first.server.failSends = 1
    const second = await boot({ dir: first.dir, server: first.server, fixture: first.fixture })
    second.service.repliesFilled()
    await vi.waitFor(() => expect(first.fixture.rows).toHaveLength(0))
    const finals = first.server.opsAt('/v1.0/card/instances').filter((op) => op.method === 'PUT')
    expect(finals.at(-1)?.body).toMatchObject({ cardData: { cardParamMap: { flowStatus: '3' } } })
    expect(second.service.stateStore.listPendingCards(CLIENT)).toHaveLength(0)
  })

  it('pairs the owner from a DM code and keeps the diagnostics free of secrets and ids', async () => {
    const { server, service, credentialStore } = await boot({ owner: false })
    const [state] = await service.listAppStates()
    expect(state.pairingCode).toMatch(/^\d{6}$/)
    await server.pushMessage(CLIENT, dm('m-pair-wrong', 'pair 000000', 'staff_owner'))
    await server.pushMessage(CLIENT, dm('m-pair', `/bind ${state.pairingCode}`, 'staff_owner'))
    await vi.waitFor(async () =>
      expect((await credentialStore.getApp(CLIENT))?.ownerStaffId).toBe('staff_owner')
    )
    const [paired] = await service.listAppStates()
    const json = JSON.stringify(
      buildDingTalkDiagnosticsBundle({
        clientId: paired.clientId,
        streamState: paired.streamState,
        streamHistory: [
          ...paired.streamHistory,
          { at: 1, state: 'failed', detail: `HTTP 401 ${SECRET}` }
        ],
        apiErrors: [
          {
            at: 1,
            path: `/session-webhook?token=${SECRET}`,
            httpStatus: 400,
            code: 'staff_owner m-pair'
          },
          { at: 2, path: '/v1.0/robot/cidGroup+e2e==', httpStatus: 500, code: 'ServiceUnavailable' }
        ],
        ownerBound: true,
        memberCount: 1,
        cardsAvailable: true
      })
    )
    for (const tainted of [
      SECRET,
      CLIENT,
      'staff_owner',
      'cidGroup',
      'Maya',
      String(state.pairingCode)
    ]) {
      expect(json).not.toContain(tainted)
    }
    expect(json).toContain('ServiceUnavailable')
  })
})
