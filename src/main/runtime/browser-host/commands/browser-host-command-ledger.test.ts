import { describe, expect, it, vi } from 'vitest'
import type { BrowserClientHostLeaseAuthority } from '#shared/browser/client-hosting/browser-client-host-protocol'
import {
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  type BrowserClientAutomationResult as BrowserClientHostCommandResult
} from '#shared/browser/client-hosting/browser-client-automation-protocol'
import { BrowserClientHostCommandDispatcher } from '../../../browser/client-hosts/commands/browser-client-host-command-dispatcher'
import { BrowserHostLeaseRegistry } from '../leases/browser-host-lease-registry'
import { BrowserHostCommandLedger } from './browser-host-command-ledger'

const authority: BrowserClientHostLeaseAuthority = {
  authorityRuntimeId: 'runtime-a',
  authorityEpoch: 'epoch-a',
  browserHostClientId: 'host-a',
  browserHostGeneration: 2,
  pageCommandProtocolVersion: 1
}

describe('BrowserHostCommandLedger', () => {
  it('settles and replays safe legacy navigation results after direct and staged receipt', async () => {
    const ledger = new BrowserHostCommandLedger({ authority })
    ledger.attach(vi.fn())
    const created = ledger.issue({
      browserPageId: 'page-a',
      pageHostGeneration: 1,
      command: { type: 'createPage', browserProfileId: 'default', executionHostKey: 'host-key-a' }
    })
    ledger.settle(resultParams(created.event, { status: 'completed' }))
    for (const staged of [false, true]) {
      const issued = ledger.issue({
        browserPageId: 'page-a',
        pageHostGeneration: 1,
        command: { type: 'automation', method: 'browser.reload', params: {}, stagedResults: true }
      })
      const reply = {
        status: 'completed' as const,
        value: {
          url: 'https://kagi.com/search?token=cache-secret&q=one',
          title: 'https://kagi.com/search?token=cache-secret&q=one'
        }
      }
      const params = resultParams(issued.event, reply)
      if (staged) {
        const json = Buffer.from(JSON.stringify(reply.value))
        ledger.stageResultChunk({ ...params, offset: 0, contentBase64: json.toString('base64') })
        ledger.settle({
          ...params,
          result: { status: 'completed', stagedValueBytes: json.byteLength }
        })
      } else {
        ledger.settle(params)
      }
      await expect(issued.result).resolves.toEqual({
        status: 'completed',
        value: {
          url: 'https://kagi.com/search?q=one',
          title: 'https://kagi.com/search?q=one'
        }
      })
      expect(ledger.settle(params)).toBe(false)
    }
  })

  it('sanitizes direct and staged legacy upload frame receipts before retaining them', async () => {
    const ledger = new BrowserHostCommandLedger({ authority })
    ledger.attach(vi.fn())
    const created = ledger.issue({
      browserPageId: 'page-a',
      pageHostGeneration: 1,
      command: { type: 'createPage', browserProfileId: 'default', executionHostKey: 'host-key-a' }
    })
    ledger.settle(resultParams(created.event, { status: 'completed' }))
    for (const [raw, safe, staged] of [
      ['https://kagi.com/search?token=frame-secret&q=one', 'https://kagi.com/search?q=one', false],
      ['https://kagi.com/search?token=frame-secret&q=one', 'https://kagi.com/search?q=one', true],
      [
        'https://example.com/frame?token=ordinary',
        'https://example.com/frame?token=ordinary',
        false
      ],
      ['https://example.com/frame?token=ordinary', 'https://example.com/frame?token=ordinary', true]
    ] as const) {
      const issued = ledger.issue({
        browserPageId: 'page-a',
        pageHostGeneration: 1,
        command: { type: 'automation', method: 'browser.upload', params: {}, stagedResults: true }
      })
      const reply = {
        status: 'completed' as const,
        value: {
          uploaded: 1,
          frameUrl: raw
        }
      }
      const params = resultParams(issued.event, reply)
      if (staged) {
        const json = Buffer.from(JSON.stringify(reply.value))
        ledger.stageResultChunk({ ...params, offset: 0, contentBase64: json.toString('base64') })
        ledger.settle({
          ...params,
          result: { status: 'completed', stagedValueBytes: json.byteLength }
        })
      } else {
        ledger.settle(params)
      }
      await expect(issued.result).resolves.toEqual({
        status: 'completed',
        value: {
          uploaded: 1,
          frameUrl: safe
        }
      })
      expect(ledger.settle(params)).toBe(false)
    }
  })
})

function resultParams(
  event: ReturnType<BrowserHostCommandLedger['issue']>['event'],
  result: BrowserClientHostCommandResult
) {
  return {
    pageCommandProtocolVersion: 1 as const,
    authorityRuntimeId: event.authorityRuntimeId,
    authorityEpoch: event.authorityEpoch,
    browserHostClientId: event.browserHostClientId,
    browserHostGeneration: event.browserHostGeneration,
    browserPageId: event.browserPageId,
    pageHostGeneration: event.pageHostGeneration,
    commandSequence: event.commandSequence,
    commandId: event.commandId,
    result
  }
}

it('keeps a restarted desktop when it quit after getting a queued close but before answering', async () => {
  const { authorityRuntimeId, authorityEpoch, browserHostClientId } = authority
  const registry = new BrowserHostLeaseRegistry({ authorityRuntimeId, authorityEpoch })
  type AttachInput = Parameters<BrowserHostLeaseRegistry['attach']>[0]
  const attach = (connectionId: string, pageInventory: AttachInput['pageInventory'] = []) =>
    registry.attach({
      browserHostClientId,
      connectionId,
      pairedDeviceId: 'device-a',
      hostCapabilities: ['webview', BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY],
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageReconciliationProtocolVersion: 1,
      leaseReconnectProtocolVersion: 1,
      pageInventory
    })
  const page = { browserPageId: 'page-a', browserProfileId: 'default', executionHostKey: 'host-a' }
  const create = (browserPageId: string) =>
    registry.createClientPage({
      ...page,
      browserPageId,
      browserHostClientId,
      pairedDeviceId: 'device-a'
    })
  // One desktop process: its real dispatcher answers, or refuses and would end the whole host.
  const runDesktop = (lease: ReturnType<typeof attach>['lease']) => {
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: { ...lease, pageCommandProtocolVersion: 1 },
      handler: () => ({ status: 'completed' })
    })
    const refusals: unknown[] = []
    const detach = registry.attachCommandDelivery(lease, (event) => {
      try {
        void dispatcher.dispatch(event).then((result) =>
          registry.settleClientPageCommand(lease, {
            ...resultParams(event, result),
            pageReconciliationProtocolVersion: 1
          })
        )
      } catch (error) {
        refusals.push(error)
      }
    })
    return { refusals, detach, dispatcher }
  }

  const first = attach('connection-1')
  const desktop = runDesktop(first.lease)
  const placement = await create('page-a')
  desktop.detach()
  first.disconnect()
  await desktop.dispatcher.close()
  expect(registry.queueAwayPageClose('page-a', placement)).toBe(true)

  const { kind: _kind, ...placed } = placement
  const returned = attach('connection-2', [
    { authorityRuntimeId, authorityEpoch, ...placed, ...page, state: 'active' }
  ])
  const received: string[] = []
  const detachReturned = registry.attachCommandDelivery(returned.lease, (event) => {
    received.push(event.command.type)
  })
  expect(received).toEqual(['closePage'])
  detachReturned()
  returned.disconnect()

  const last = attach('connection-3')
  const restarted = runDesktop(last.lease)
  try {
    expect(restarted.refusals).toEqual([])
    expect(registry.getPlacement('page-a')).toBeUndefined()
    await expect(create('page-b')).resolves.toMatchObject({ kind: 'client' })
  } finally {
    restarted.detach()
    await restarted.dispatcher.close()
    last.release()
  }
})
