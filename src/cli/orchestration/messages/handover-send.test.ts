import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
  ORCHESTRATION_SEND_HANDOVER_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import { ORCHESTRATION_COMMAND_SCOPED_FLAG_HELP } from '../../discovery/orchestration-command-flag-help'
import { ORCHESTRATION_SEND_COMMAND_SPEC } from '../../specs/orchestration-send-spec'

const { printOrchestrationResultMock, printResultMock } = vi.hoisted(() => ({
  printOrchestrationResultMock: vi.fn(),
  printResultMock: vi.fn()
}))
vi.mock('../../output/command-result-output', () => ({ printResult: printResultMock }))
vi.mock('../agent-view', () => ({ printOrchestrationResult: printOrchestrationResultMock }))
vi.mock('../../terminals/terminal-selector', () => ({ getTerminalHandle: vi.fn() }))

import { ORCHESTRATION_HANDLERS } from '../orchestration-handlers'

function mockClient(capabilities: readonly string[], result?: unknown) {
  const call = vi.fn(
    async (
      _method: string,
      _params: unknown,
      options?: { requestSelection?: { paramsForStatus: (s: unknown) => unknown } }
    ) => {
      options?.requestSelection?.paramsForStatus({ capabilities })
      return { result }
    }
  )
  const ensureOrchestrationContractCompatible = vi.fn(async () => ({
    runtimeId: 'rt-1',
    capabilities: [...capabilities]
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only call and ensureOrchestrationContractCompatible.
  const client = { call, ensureOrchestrationContractCompatible } as unknown as RuntimeClient
  return { client, call, ensureOrchestrationContractCompatible }
}

function runSend(client: RuntimeClient, flagEntries: [string, string | boolean][]) {
  return ORCHESTRATION_HANDLERS['orchestration send']({
    flags: new Map<string, string | boolean>(flagEntries),
    client,
    cwd: '/tmp/repo',
    json: false
  })
}

describe('orchestration send --type handover CLI', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('rejects incompatible flags with --type handover before calling the runtime', async () => {
    const { client, call } = mockClient([
      ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY,
      ORCHESTRATION_SEND_HANDOVER_RUNTIME_CAPABILITY
    ])
    const base: [string, string | boolean][] = [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['subject', 'Move topic'],
      ['type', 'handover']
    ]

    const invalidCases: [string, [string, string | boolean][]][] = [
      ['missing --to', base],
      ['dispatch recipient', [...base, ['to', 'dispatch:ctx_1']]],
      ['group recipient', [...base, ['to', '@all']]],
      ['terminal recipient', [...base, ['to', 'term_1']]],
      ['--on paired server', [...base, ['to', 'bot:Ranger'], ['on', 'linux-box']]],
      ['--on-client paired computer', [...base, ['to', 'bot:Ranger'], ['on-client', 'mac-1']]],
      ['--thread-id', [...base, ['to', 'bot:Ranger'], ['thread-id', 'msg_1']]],
      ['--run', [...base, ['to', 'bot:Ranger'], ['run', 'run_1']]],
      ['--for', [...base, ['to', 'bot:Ranger'], ['for', 'msg_q']]],
      ['--interrupt', [...base, ['to', 'bot:Ranger'], ['interrupt', true]]],
      ['--delivery immediate', [...base, ['to', 'bot:Ranger'], ['delivery', 'immediate']]],
      ['--payload', [...base, ['to', 'bot:Ranger'], ['payload', '{"k":1}']]],
      ['--file', [...base, ['to', 'bot:Ranger'], ['file', '/tmp/a.txt']]],
      [
        '--chat without bot:',
        [...base, ['to', 'orca_session_id:44444444-4444-4444-8444-444444444444'], ['chat', 'new']]
      ]
    ]

    for (const [_label, flags] of invalidCases) {
      await expect(runSend(client, flags)).rejects.toBeInstanceOf(RuntimeClientError)
    }
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses --type handover against an older runtime missing the handover capability', async () => {
    const { client, call } = mockClient([ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY])

    await expect(
      runSend(client, [
        ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
        ['to', 'bot:Ranger'],
        ['chat', '44444444-4444-4444-8444-444444444444'],
        ['type', 'handover'],
        ['subject', 'Move topic']
      ])
    ).rejects.toMatchObject({
      code: 'unsupported_capability',
      message: expect.stringContaining('--type handover')
    })
    expect(call).not.toHaveBeenCalled()
  })

  it('sends --type handover with --chat and --item together and formats the one-way delivery receipt', async () => {
    const receipt = {
      handover: {
        delivered: true as const,
        botId: 'ranger',
        botName: 'Ranger',
        fromChatId: '11111111-1111-4111-8111-111111111111',
        targetChatId: '44444444-4444-4444-8444-444444444444',
        targetSessionId: '44444444-4444-4444-8444-444444444444',
        targetChatTitle: 'Systems Architecture',
        clientMessageId: 'msg_handover_1',
        transferredItem: {
          number: 7,
          uid: 'item-uid-7',
          title: 'Storage spec',
          previousChatId: '11111111-1111-4111-8111-111111111111',
          eventId: 'e12'
        }
      },
      next: 'Handed over to Systems Architecture (one-way; no reply will come back to this chat). Item #7 is now owned by that chat.'
    }
    const { client, call } = mockClient(
      [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY, ORCHESTRATION_SEND_HANDOVER_RUNTIME_CAPABILITY],
      receipt
    )

    await runSend(client, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Move storage spec'],
      ['body', 'Continue directly with the owner.']
    ])

    expect(call).toHaveBeenCalledWith(
      'orchestration.send',
      expect.objectContaining({
        to: 'bot:Ranger',
        chat: '44444444-4444-4444-8444-444444444444',
        item: '7',
        type: 'handover',
        subject: 'Move storage spec'
      }),
      expect.anything()
    )
    expect(printOrchestrationResultMock).toHaveBeenCalledTimes(1)
    const view = printOrchestrationResultMock.mock.calls[0]![2]
    expect(view.fields(receipt)).toMatchObject({
      handedOverTo: '44444444-4444-4444-8444-444444444444',
      delivery: 'delivered',
      transferredItem: 7
    })

    // Also verify --full formatting
    await runSend(client, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Move storage spec'],
      ['full', true]
    ])
    expect(printResultMock).toHaveBeenCalledTimes(1)
    const formatter = printResultMock.mock.calls[0]![2]
    const formatted = formatter(receipt)
    expect(formatted).toContain('Handed over to')
    expect(formatted).toContain('item #7')
  })

  it('formats pending acceptance and post-delivery item transfer failure receipts in default and --full output', async () => {
    const pendingReceipt = {
      handover: {
        delivered: false,
        pending: true as const,
        botId: 'ranger',
        botName: 'Ranger',
        fromChatId: '11111111-1111-4111-8111-111111111111',
        targetChatId: '44444444-4444-4444-8444-444444444444',
        targetSessionId: '44444444-4444-4444-8444-444444444444',
        targetChatTitle: 'Systems Architecture',
        clientMessageId: 'msg_pending_1',
        itemNotTransferred: {
          number: 7,
          uid: 'item-uid-7',
          code: 'delivery_pending',
          reason: 'Turn acceptance in the target chat is still pending.'
        }
      },
      next: 'Handover to Systems Architecture is still pending acceptance.'
    }
    const { client } = mockClient(
      [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY, ORCHESTRATION_SEND_HANDOVER_RUNTIME_CAPABILITY],
      pendingReceipt
    )

    await runSend(client, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Pending handover']
    ])
    const view = printOrchestrationResultMock.mock.calls[0]![2]
    expect(view.fields(pendingReceipt)).toMatchObject({
      handedOverTo: '44444444-4444-4444-8444-444444444444',
      delivery: 'pending',
      itemNotTransferred: 7,
      itemNotTransferredReason: 'Turn acceptance in the target chat is still pending.'
    })

    await runSend(client, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Pending handover'],
      ['full', true]
    ])
    const formatter = printResultMock.mock.calls[0]![2]
    const formatted = formatter(pendingReceipt)
    expect(formatted).toContain('pending acceptance')
    expect(formatted).toContain('item #7 not transferred')

    // Queued behind an active turn with --item reports queued + itemNotTransferred without claiming transfer.
    const queuedReceipt = {
      handover: {
        delivered: false,
        queued: true as const,
        botId: 'ranger',
        botName: 'Ranger',
        fromChatId: '11111111-1111-4111-8111-111111111111',
        targetChatId: '44444444-4444-4444-8444-444444444444',
        targetSessionId: '44444444-4444-4444-8444-444444444444',
        targetChatTitle: 'Systems Architecture',
        clientMessageId: 'msg_queued_1',
        itemNotTransferred: {
          number: 7,
          uid: 'item-uid-7',
          code: 'delivery_queued',
          reason:
            'Handover turn is queued behind an active turn in the target chat and not yet accepted; item ownership is unchanged and will not transfer automatically when accepted.'
        }
      },
      next: 'Queued one-way handover into Systems Architecture. Item #7 ownership is unchanged and will not transfer automatically when accepted; check the target chat and reassign it separately once accepted.'
    }
    const queuedClient = mockClient(
      [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY, ORCHESTRATION_SEND_HANDOVER_RUNTIME_CAPABILITY],
      queuedReceipt
    ).client
    await runSend(queuedClient, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Queued handover']
    ])
    const queuedView = printOrchestrationResultMock.mock.calls[1]![2]
    expect(queuedView.fields(queuedReceipt)).toMatchObject({
      handedOverTo: '44444444-4444-4444-8444-444444444444',
      delivery: 'queued',
      itemNotTransferred: 7,
      itemNotTransferredReason: expect.stringMatching(/unchanged.*will not transfer automatically/i)
    })

    await runSend(queuedClient, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Queued handover'],
      ['full', true]
    ])
    const queuedFormatter = printResultMock.mock.calls[1]![2]
    const queuedFormatted = queuedFormatter(queuedReceipt)
    expect(queuedFormatted).toContain('queued behind active turn')
    expect(queuedFormatted).toContain('item #7 not transferred')
    expect(queuedFormatted).toContain('will not transfer automatically')

    // Uncertain item transfer after confirmed delivery renders itemTransferUncertain, NOT itemNotTransferred.
    const uncertainReceipt = {
      handover: {
        delivered: true,
        botId: 'ranger',
        botName: 'Ranger',
        fromChatId: '11111111-1111-4111-8111-111111111111',
        targetChatId: '44444444-4444-4444-8444-444444444444',
        targetSessionId: '44444444-4444-4444-8444-444444444444',
        targetChatTitle: 'Systems Architecture',
        clientMessageId: 'msg_uncertain_1',
        itemTransferUncertain: {
          number: 7,
          uid: 'item-uid-7',
          code: 'items_unavailable',
          reason: 'DB worker timed out after write.'
        }
      },
      next: 'Handed over to Systems Architecture. Warning: could not confirm whether item #7 transferred (DB worker timed out after write.). Check `orca bot item show 7` before taking any action.'
    }
    const uncertainClient = mockClient(
      [ORCHESTRATION_CONTRACT_RUNTIME_CAPABILITY, ORCHESTRATION_SEND_HANDOVER_RUNTIME_CAPABILITY],
      uncertainReceipt
    ).client
    await runSend(uncertainClient, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Uncertain transfer handover']
    ])
    const uncertainView = printOrchestrationResultMock.mock.calls[2]![2]
    expect(uncertainView.fields(uncertainReceipt)).toMatchObject({
      handedOverTo: '44444444-4444-4444-8444-444444444444',
      delivery: 'delivered',
      itemTransferUncertain: 7,
      itemTransferUncertainReason: 'DB worker timed out after write.'
    })
    expect(uncertainView.fields(uncertainReceipt).itemNotTransferred).toBeUndefined()

    await runSend(uncertainClient, [
      ['from', 'orca_session_id:11111111-1111-4111-8111-111111111111'],
      ['to', 'bot:Ranger'],
      ['chat', '44444444-4444-4444-8444-444444444444'],
      ['item', '7'],
      ['type', 'handover'],
      ['subject', 'Uncertain transfer handover'],
      ['full', true]
    ])
    const uncertainFormatter = printResultMock.mock.calls[2]![2]
    const uncertainFormatted = uncertainFormatter(uncertainReceipt)
    expect(uncertainFormatted).toContain('item #7 transfer unconfirmed')
    expect(uncertainFormatted).not.toContain('not transferred')
  })

  it('documents --type handover in CLI spec notes and flag help', () => {
    const help = ORCHESTRATION_COMMAND_SCOPED_FLAG_HELP['orchestration send']!
    expect(help.type).toContain('handover')
    expect(help.item).toContain('handover')
    expect(ORCHESTRATION_SEND_COMMAND_SPEC.notes?.join('\n')).toContain('--type handover')
  })
})
