import { describe, expect, it } from 'vitest'
import { CONNECTOR_CONNECT_SOURCES as CLOUD_CONNECT_SOURCES } from '../../../cloud/packages/connector-contract/src/connect-messages'
import {
  ComputerOpenAskedSchema as CloudComputerOpenAskedSchema,
  ComputerOpenStateSchema as CloudComputerOpenStateSchema,
  ComputerRegisterSchema as CloudComputerRegisterSchema,
  ComputersSchema as CloudComputersSchema
} from '../../../cloud/packages/connector-contract/src/computer-messages'
import { CONNECTOR_PATHS as CLOUD_CONNECTOR_PATHS } from '../../../cloud/packages/connector-contract/src/connector-endpoints'
import {
  CONNECTOR_ITEM_ASK_CARD_FEATURE as CLOUD_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE as CLOUD_ITEM_ASK_CARD_REFRESH_FEATURE,
  CONNECTOR_ITEM_ASK_LIMITS as CLOUD_ITEM_ASK_LIMITS,
  CONNECTOR_ITEM_ASK_SYNC_STATUSES as CLOUD_ITEM_ASK_SYNC_STATUSES,
  CONNECTOR_ITEM_ASK_TERMINAL_REASONS as CLOUD_ITEM_ASK_TERMINAL_REASONS,
  ConnectorItemAskSyncRequestSchema as CloudItemAskSyncRequestSchema,
  ConnectorItemAskSyncResponseSchema as CloudItemAskSyncResponseSchema
} from '../../../cloud/packages/connector-contract/src/item-ask-messages'
import {
  CONNECTOR_CLOUD_FEATURES,
  CONNECTOR_CONNECT_SOURCES,
  CONNECTOR_FEATURES,
  CONNECTOR_ITEM_ASK_CARD_FEATURE,
  CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE,
  CONNECTOR_ITEM_ASK_LIMITS,
  CONNECTOR_ITEM_ASK_SYNC_STATUSES,
  CONNECTOR_ITEM_ASK_TERMINAL_REASONS,
  CONNECTOR_PATHS,
  ConnectorDelivery,
  ConnectorItemAskSyncRequest,
  ConnectorItemAskSyncResponse,
  ConnectorPollResponse
} from '../../shared/connectors/connector-cloud-contract'
import {
  ComputerOpenAskedSchema,
  ComputerOpenStateSchema,
  ComputerRegisterSchema,
  ComputersSchema
} from '../../shared/connector-computer-contract'
import { ConnectorLinksResponseSchema } from '../../shared/connectors/connector-links-contract'

// src/shared copies the cloud contract (the CLI can't reach cloud files); a copy that drifts sends
// trips to routes the cloud doesn't serve. Cloud may add a newer source before desktop exposes it.
describe('mirrored connector constants', () => {
  it('lists only connect sources the cloud serves', () => {
    for (const source of CONNECTOR_CONNECT_SOURCES) {
      expect(CLOUD_CONNECT_SOURCES).toContain(source)
    }
  })

  it('reads every computers answer as the cloud contract does', () => {
    expect(CONNECTOR_PATHS.computers).toBe(CLOUD_CONNECTOR_PATHS.computers)
    const publicKey = Buffer.alloc(32, 7).toString('base64')
    const row = {
      computerId: 'c1',
      name: 'Mac',
      platform: 'darwin',
      publicKey,
      online: true,
      lastActiveAt: 1
    }
    const ask = {
      requestId: 'r1',
      accountId: 'a',
      sessionId: 's',
      sealKey: publicKey,
      expiresAt: 1
    }
    const many = (length: number, value: unknown) => Array.from({ length }, () => value)
    const list = (...rows: unknown[]) => ({ v: 1, serverNow: 1, computers: rows })
    const register = (openRequests: unknown[], removedSessionIds: unknown) => ({
      v: 1,
      serverNow: 1,
      openRequests,
      removedSessionIds,
      wake: { wakeUrl: 'wss://wake.test/', safetyPollMs: 30_000 }
    })
    const same = (
      copy: { safeParse: (value: unknown) => { data?: unknown } },
      cloud: { safeParse: (value: unknown) => { data?: unknown } },
      samples: unknown[]
    ) => {
      for (const sample of samples) {
        expect(copy.safeParse(sample).data).toEqual(cloud.safeParse(sample).data)
      }
    }
    same(ComputersSchema, CloudComputersSchema, [
      list(),
      list(row, { ...row, publicKey: 'x' }, null),
      list({}),
      list(...many(100, row)),
      list(...many(101, row))
    ])
    same(ComputerRegisterSchema, CloudComputerRegisterSchema, [
      register([ask, { ...ask, sealKey: 'x' }], ['s']),
      register(
        [
          { ...ask, phonePass: 'a.b.c' },
          { ...ask, phonePass: many(9, 1) }
        ],
        []
      ),
      register(
        [
          { ...ask, phonePass: 'x'.repeat(4096) },
          { ...ask, phonePass: 'x'.repeat(4097) }
        ],
        []
      ),
      register([], undefined),
      register([], many(200, 's')),
      register([], many(201, 's')),
      register(many(20, ask), []),
      register(many(21, ask), []),
      { ...register([], []), wake: { future: true } },
      ...[
        'not-a-url',
        'https://wake.test/',
        'ws://wake.test/',
        'ws://localhost.wake.test/',
        'ws://localhost:80/',
        'ws://[::1]/'
      ].map((wakeUrl) => ({ ...register([], []), wake: { wakeUrl, safetyPollMs: 30_000 } }))
    ])
    same(ComputerOpenAskedSchema, CloudComputerOpenAskedSchema, [
      { requestId: 'r1', serverNow: 1 },
      { requestId: 'a/b', serverNow: 1 }
    ])
    same(ComputerOpenStateSchema, CloudComputerOpenStateSchema, [
      { v: 1, state: 'waiting' },
      { v: 1, state: 'opened', sealedCode: 'x'.repeat(8192) },
      { v: 1, state: 'opened', sealedCode: 'x'.repeat(8193) },
      { v: 1, state: 'refused', reason: 'a_newer_reason' }
    ])
  })

  it('skips unknown future link sources on older desktops', () => {
    const parsed = ConnectorLinksResponseSchema.parse({
      links: [
        {
          source: 'github',
          workspaceId: 'github.com',
          workspaceName: '',
          userId: '10001',
          name: 'example',
          linkedAt: 1_800_000_000_000
        },
        {
          source: 'future_chat',
          workspaceId: 'future.example',
          workspaceName: '',
          userId: '200000000000000002',
          name: 'Example User',
          linkedAt: 1_800_000_000_000
        }
      ]
    })
    expect(parsed.links).toEqual([
      {
        source: 'github',
        workspaceId: 'github.com',
        workspaceName: '',
        userId: '10001',
        name: 'example',
        linkedAt: 1_800_000_000_000
      }
    ])
  })

  it('keeps item-ask limits, enums, path, feature constant, and codecs in parity with cloud contract', () => {
    expect(CONNECTOR_ITEM_ASK_LIMITS).toEqual(CLOUD_ITEM_ASK_LIMITS)
    expect(CONNECTOR_ITEM_ASK_TERMINAL_REASONS).toEqual(CLOUD_ITEM_ASK_TERMINAL_REASONS)
    expect(CONNECTOR_ITEM_ASK_SYNC_STATUSES).toEqual(CLOUD_ITEM_ASK_SYNC_STATUSES)
    expect(CONNECTOR_PATHS.itemAsks).toBe(CLOUD_CONNECTOR_PATHS.itemAsks)
    expect(CONNECTOR_ITEM_ASK_CARD_FEATURE).toBe(CLOUD_ITEM_ASK_CARD_FEATURE)
    expect(CONNECTOR_ITEM_ASK_CARD_FEATURE).toBe('item.ask.card')
    expect(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE).toBe(CLOUD_ITEM_ASK_CARD_REFRESH_FEATURE)
    expect(CONNECTOR_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)
    expect(CONNECTOR_CLOUD_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_FEATURE)
    expect(CONNECTOR_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE)
    expect(CONNECTOR_CLOUD_FEATURES).not.toContain(CONNECTOR_ITEM_ASK_CARD_REFRESH_FEATURE)

    const openSync = {
      v: 1,
      state: 'open',
      botId: 'bot-1',
      itemUid: 'item-1',
      cycle: 5,
      askEventId: 6,
      revision: 2,
      conversation: { source: 'slack', externalId: 'T1:C1:1800000000.000100:U0BOT' },
      itemNumber: 42,
      title: 'Deploy approval',
      content: {
        mode: 'structured',
        questions: [{ prompt: 'Ship now?', options: [{ label: 'Yes' }, { label: 'Wait' }] }]
      }
    }
    expect(ConnectorItemAskSyncRequest.safeParse(openSync).success).toBe(
      CloudItemAskSyncRequestSchema.safeParse(openSync).success
    )
    expect(ConnectorItemAskSyncRequest.safeParse(openSync).success).toBe(true)

    const refreshSync = { ...openSync, refresh: true as const }
    expect(ConnectorItemAskSyncRequest.safeParse(refreshSync).success).toBe(
      CloudItemAskSyncRequestSchema.safeParse(refreshSync).success
    )
    expect(ConnectorItemAskSyncRequest.safeParse(refreshSync).success).toBe(true)

    const terminalSync = {
      v: 1,
      state: 'terminal',
      botId: 'bot-1',
      itemUid: 'item-1',
      cycle: 5,
      revision: 3,
      conversation: { source: 'slack', externalId: 'T1:C1:1800000000.000100:U0BOT' },
      reason: 'done',
      title: 'Deploy approval',
      itemNumber: 42
    }
    expect(ConnectorItemAskSyncRequest.safeParse(terminalSync).success).toBe(
      CloudItemAskSyncRequestSchema.safeParse(terminalSync).success
    )
    expect(ConnectorItemAskSyncRequest.safeParse(terminalSync).success).toBe(true)

    const refillPoll = {
      v: 1,
      serverNow: 1_900_000_000_000,
      holdMs: 5_000,
      deliveries: [],
      refillItemAsks: true
    }
    expect(ConnectorPollResponse.parse(refillPoll).refillItemAsks).toBe(true)
    expect(
      ConnectorPollResponse.parse({ ...refillPoll, refillItemAsks: false }).refillItemAsks
    ).toBe(undefined)

    const response = { status: 'queued', cycle: 5, revision: 2, receiptId: 'post-1' }
    expect(ConnectorItemAskSyncResponse.safeParse(response).success).toBe(
      CloudItemAskSyncResponseSchema.safeParse(response).success
    )
    expect(ConnectorItemAskSyncResponse.safeParse(response).success).toBe(true)

    const delivery = {
      deliveryId: 'del-item-1',
      seq: 1,
      expiresAt: 1_900_000_000_000,
      conversation: { source: 'slack', externalId: 'item-ask:item-1:5' },
      kind: 'item_answer',
      botId: 'bot-1',
      itemUid: 'item-1',
      cycle: 5,
      askEventId: 6,
      revision: 2,
      interactionId: 'view-1',
      originConversation: { source: 'slack', externalId: 'T1:C1:1800000000.000100:U0BOT' },
      actor: { userId: 'U123', role: 'owner' },
      answer: { mode: 'prose', text: 'Ship it' }
    }
    expect(ConnectorDelivery.safeParse(delivery).success).toBe(true)
  })
})
