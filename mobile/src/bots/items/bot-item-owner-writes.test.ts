import { describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../src/shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  addOwnerBotItem,
  buildCrossHostMoveDescription,
  editOwnerBotItem,
  moveBotItemAcrossHosts,
  reassignOwnerBotItem
} from './bot-item-owner-writes'

const NOW = 1_700_000_000_000

function sampleItem(overrides: Partial<BotItem> = {}): BotItem {
  return makeTestBotItem(42, {
    uid: 'item-1',
    owner: { botId: 'bot-a', name: 'Studio Bot' },
    title: 'Deploy update',
    description: 'Original notes',
    doneMeans: 'Service healthy',
    status: 'working',
    question: null,
    wait: null,
    closeNote: null,
    version: 3,
    lastEventId: '10',
    othersLastEventId: '9',
    snoozedUntil: null,
    chat: { id: 'home', kind: 'home', title: null },
    madeBy: null,
    links: [],
    lastActivityAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
    closedAt: null,
    ...overrides
  })
}

function mockClient(handler: (method: string, params: Record<string, unknown>) => unknown) {
  const sendRequest = vi.fn(async (method: string, params: Record<string, unknown>) => ({
    ok: true as const,
    result: handler(method, params)
  }))
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: These RPC operations only read the send-request method.
    client: { sendRequest } as unknown as RpcClient,
    sendRequest
  }
}

describe('owner bot item write operations', () => {
  it('addOwnerBotItem sends startImmediately and parses item + woke', async () => {
    const created = sampleItem({ uid: 'new-1', number: 101, status: 'working' })
    const { client, sendRequest } = mockClient(() => ({
      item: created,
      eventId: 'evt-1',
      woke: true
    }))

    const outcome = await addOwnerBotItem(client, {
      botId: 'bot-a',
      title: 'Deploy update',
      startImmediately: true,
      status: 'working',
      requestId: 'req-1'
    })

    expect(outcome).toEqual({
      kind: 'done',
      value: { item: created, eventId: 'evt-1', woke: true }
    })
    expect(sendRequest).toHaveBeenCalledWith(
      'bots.items.owner.add',
      expect.objectContaining({
        botId: 'bot-a',
        title: 'Deploy update',
        startImmediately: true,
        status: 'working',
        requestId: 'req-1'
      }),
      expect.anything()
    )
  })

  it('editOwnerBotItem sends expectedVersion and edited fields', async () => {
    const updated = sampleItem({ title: 'Updated title', version: 4 })
    const { client, sendRequest } = mockClient(() => ({
      item: updated,
      eventId: 'evt-2',
      woke: true
    }))

    const outcome = await editOwnerBotItem(client, {
      botId: 'bot-a',
      item: 'item-1',
      expectedVersion: 3,
      title: 'Updated title'
    })

    expect(outcome.kind).toBe('done')
    expect(sendRequest).toHaveBeenCalledWith(
      'bots.items.owner.edit',
      expect.objectContaining({
        botId: 'bot-a',
        item: 'item-1',
        expectedVersion: 3,
        title: 'Updated title'
      }),
      expect.anything()
    )
  })

  it('reassignOwnerBotItem sends atomic same-host assignee payload', async () => {
    const { client, sendRequest } = mockClient(() => ({ ok: true }))

    const outcome = await reassignOwnerBotItem(client, {
      botId: 'bot-a',
      item: 'item-1',
      to: { kind: 'bot', botId: 'bot-b' }
    })

    expect(outcome.kind).toBe('done')
    expect(sendRequest).toHaveBeenCalledWith(
      'bots.items.owner.reassign',
      expect.objectContaining({
        botId: 'bot-a',
        item: 'item-1',
        assignee: { kind: 'bot', botId: 'bot-b' }
      }),
      expect.anything()
    )
  })

  it('moveBotItemAcrossHosts creates on destination with back-ref then cancels source with forward-ref', async () => {
    const sourceItem = sampleItem()
    const createdOnDest = sampleItem({ uid: 'dest-uid', number: 7 })
    const source = mockClient(() => ({ ok: true }))
    const dest = mockClient(() => ({ item: createdOnDest, eventId: 'evt-9', woke: true }))

    const outcome = await moveBotItemAcrossHosts({
      sourceClient: source.client,
      targetClient: dest.client,
      item: sourceItem,
      sourceBotName: 'Studio Bot',
      sourceHostLabel: 'Mac Studio',
      targetBotId: 'bot-ha',
      targetBotName: 'HA Bot',
      targetHostLabel: 'orca-ha',
      cancelTakesNoReason: true
    })

    expect(outcome).toEqual({
      kind: 'done',
      createdItem: createdOnDest,
      sourceCanceled: true
    })
    expect(dest.sendRequest).toHaveBeenCalledWith(
      'bots.items.owner.add',
      expect.objectContaining({
        botId: 'bot-ha',
        title: 'Deploy update',
        description: buildCrossHostMoveDescription(
          'Original notes',
          'Studio Bot',
          'Mac Studio',
          42
        ),
        doneMeans: 'Service healthy',
        startImmediately: true,
        status: 'working'
      }),
      expect.anything()
    )
    expect(source.sendRequest).toHaveBeenCalledWith(
      'bots.items.owner.status',
      expect.objectContaining({
        items: ['item-1'],
        status: 'canceled',
        reason: 'Moved to HA Bot on orca-ha (#7)'
      }),
      expect.anything()
    )
  })

  it('moveBotItemAcrossHosts does not cancel source when destination creation is refused', async () => {
    const source = mockClient(() => ({ ok: true }))
    const destSend = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: 'method_not_found', message: 'Host needs update' }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The destination only sends the owner-add RPC.
    const destClient = { sendRequest: destSend } as unknown as RpcClient

    const outcome = await moveBotItemAcrossHosts({
      sourceClient: source.client,
      targetClient: destClient,
      item: sampleItem(),
      sourceBotName: 'Studio Bot',
      sourceHostLabel: 'Mac Studio',
      targetBotId: 'bot-ha',
      targetBotName: 'HA Bot',
      targetHostLabel: 'orca-ha',
      cancelTakesNoReason: true
    })

    expect(outcome.kind).toBe('failed')
    expect(source.sendRequest).not.toHaveBeenCalled()
  })
})
