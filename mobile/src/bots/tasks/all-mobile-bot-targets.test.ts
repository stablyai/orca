import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../src/shared/bots/bot.test-fixture'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../src/shared/bots/bot-sidebar-view'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { phoneBotSchema, type PhoneBot } from '../host-bots-operations'
import { hostBotsKey } from '../host-bots-read'
import { aggregateMobileBotTargets, pickDefaultTaskBotTarget } from './all-mobile-bot-targets'

function makeBot(overrides: Partial<PhoneBot> & { id: string; name: string }): PhoneBot {
  return phoneBotSchema.parse({
    ...makeTestBot(),
    folder: `/bots/${overrides.id}`,
    folderWorkspaceId: `ws-${overrides.id}`,
    avatar: null,
    paused: false,
    agent: 'claude',
    updatedAt: 1_700_000_000_000,
    ...overrides
  })
}

function makeClient(label: string): RpcClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Routing uses only request and connection state for these client stubs.
  return {
    sendRequest: vi.fn().mockResolvedValue({ ok: true, result: { label } }),
    getState: () => 'connected',
    onStateChange: () => () => {}
  } as unknown as RpcClient
}

function botsRead(bots: PhoneBot[], needsYou: Record<string, number> = {}, enabled = true) {
  return {
    kind: 'bots' as const,
    bots,
    hideBotCreated: false,
    view: { ...DEFAULT_BOT_SIDEBAR_VIEW },
    enabled,
    takesCreate: true,
    takesTemplates: true,
    waits: {},
    needsYou
  }
}

describe('aggregateMobileBotTargets', () => {
  it('deduplicates direct paired host over relayed twin sharing installationId', () => {
    const studioClient = makeClient('studio')
    const haClient = makeClient('ha-direct')
    const studioBot = makeBot({ id: 'bot-studio', name: 'Studio Bot' })
    const haBot = makeBot({ id: 'bot-ha', name: 'HA Bot' })
    const relayedExec: ExecutionHostId = 'runtime:orca-ha'

    const result = aggregateMobileBotTargets([
      {
        pairedHostId: 'host-studio',
        hostName: 'Mac Studio',
        client: studioClient,
        online: true,
        answers: [
          {
            key: hostBotsKey('host-studio', LOCAL_EXECUTION_HOST_ID),
            pairedHostId: 'host-studio',
            executionHost: LOCAL_EXECUTION_HOST_ID,
            installationId: 'install-studio',
            answer: botsRead([studioBot], { 'bot-studio': 2 })
          },
          {
            key: hostBotsKey('host-studio', relayedExec),
            pairedHostId: 'host-studio',
            executionHost: relayedExec,
            serverLabel: 'orca-ha',
            installationId: 'install-ha',
            answer: botsRead([haBot], { 'bot-ha': 1 })
          }
        ]
      },
      {
        pairedHostId: 'host-ha',
        hostName: 'orca-ha',
        client: haClient,
        online: true,
        answers: [
          {
            key: hostBotsKey('host-ha', LOCAL_EXECUTION_HOST_ID),
            pairedHostId: 'host-ha',
            executionHost: LOCAL_EXECUTION_HOST_ID,
            installationId: 'install-ha',
            answer: botsRead([haBot], { 'bot-ha': 3 })
          }
        ]
      }
    ])

    expect(result.targets).toHaveLength(2)
    const haTarget = result.targets.find((target) => target.bot.id === 'bot-ha')
    expect(haTarget?.pairedHostId).toBe('host-ha')
    expect(haTarget?.executionHost).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(haTarget?.client).toBe(haClient)
    expect(result.needsYouTotal).toBe(5)
    expect(result.machines.map((m) => m.hostName)).toEqual(['Mac Studio', 'orca-ha'])
  })

  it('keeps relayed server bots when not directly paired and scopes their RPC client', () => {
    const studioClient = makeClient('studio')
    const studioBot = makeBot({ id: 'bot-studio', name: 'Studio Bot' })
    const haBot = makeBot({ id: 'bot-ha', name: 'HA Bot' })
    const relayedExec: ExecutionHostId = 'runtime:orca-ha'

    const result = aggregateMobileBotTargets([
      {
        pairedHostId: 'host-studio',
        hostName: 'Mac Studio',
        client: studioClient,
        online: true,
        answers: [
          {
            key: hostBotsKey('host-studio', LOCAL_EXECUTION_HOST_ID),
            pairedHostId: 'host-studio',
            executionHost: LOCAL_EXECUTION_HOST_ID,
            installationId: 'install-studio',
            answer: botsRead([studioBot])
          },
          {
            key: hostBotsKey('host-studio', relayedExec),
            pairedHostId: 'host-studio',
            executionHost: relayedExec,
            serverLabel: 'orca-ha',
            installationId: 'install-ha',
            answer: botsRead([haBot], { 'bot-ha': 1 })
          }
        ]
      }
    ])

    expect(result.targets).toHaveLength(2)
    const haTarget = result.targets.find((target) => target.bot.id === 'bot-ha')
    expect(haTarget?.hostName).toBe('orca-ha')
    expect(haTarget?.executionHost).toBe(relayedExec)
    // Relayed target uses a scoped wrapper distinct from the raw paired client.
    expect(haTarget?.client).not.toBe(studioClient)
    expect(haTarget?.client).not.toBeNull()
  })

  it('deduplicates by (bot.id, folderWorkspaceId) when installationId is absent, preferring direct online', () => {
    const directClient = makeClient('direct')
    const relayClient = makeClient('relay')
    const sameBot = makeBot({ id: 'bot-1', name: 'Ops', folderWorkspaceId: 'ws-shared' })
    const relayedExec: ExecutionHostId = 'runtime:orca-ha'

    const result = aggregateMobileBotTargets([
      {
        pairedHostId: 'host-studio',
        hostName: 'Mac Studio',
        client: relayClient,
        online: true,
        answers: [
          {
            key: hostBotsKey('host-studio', relayedExec),
            pairedHostId: 'host-studio',
            executionHost: relayedExec,
            serverLabel: 'orca-ha',
            answer: botsRead([sameBot])
          }
        ]
      },
      {
        pairedHostId: 'host-ha',
        hostName: 'orca-ha',
        client: directClient,
        online: true,
        answers: [
          {
            key: hostBotsKey('host-ha', LOCAL_EXECUTION_HOST_ID),
            pairedHostId: 'host-ha',
            executionHost: LOCAL_EXECUTION_HOST_ID,
            answer: botsRead([sameBot])
          }
        ]
      }
    ])

    expect(result.targets).toHaveLength(1)
    expect(result.targets[0]?.pairedHostId).toBe('host-ha')
    expect(result.targets[0]?.executionHost).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('pickDefaultTaskBotTarget prefers remembered lastBotKey, else first online unpaused bot', () => {
    const client = makeClient('studio')
    const paused = makeBot({ id: 'bot-paused', name: 'Alpha', paused: true })
    const active = makeBot({ id: 'bot-active', name: 'Beta', paused: false })
    const { targets } = aggregateMobileBotTargets([
      {
        pairedHostId: 'host-studio',
        hostName: 'Mac Studio',
        client,
        online: true,
        answers: [
          {
            key: hostBotsKey('host-studio', LOCAL_EXECUTION_HOST_ID),
            pairedHostId: 'host-studio',
            executionHost: LOCAL_EXECUTION_HOST_ID,
            answer: botsRead([paused, active])
          }
        ]
      }
    ])

    expect(pickDefaultTaskBotTarget(targets, null)?.bot.id).toBe('bot-active')
    expect(pickDefaultTaskBotTarget(targets, targets[0]!.key)?.bot.id).toBe('bot-paused')
  })
})
