import { spawn } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import type {
  ProviderRelayInfo,
  ProviderRelayListResult
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'

const AGENT = 'codex-liveness-test'
const PROVIDER = 'codex'

function makeRelay(
  relayId: string,
  chatKey: string,
  overrides: Partial<ProviderRelayInfo> = {}
): ProviderRelayInfo {
  return {
    relayId,
    chatKey,
    agent: AGENT,
    pid: process.pid,
    spawnedAtMs: 1,
    attached: false,
    exit: null,
    nextSeq: 10,
    ackedSeq: 10,
    pendingCount: 0,
    ...overrides
  }
}

function makeRecord(chatKey: string, instance: string, relayId: string, startedAtMs: number) {
  return {
    sessionId: chatKey,
    provider: PROVIDER,
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed' as const,
      daemon: { instance, pid: process.pid, startedAtMs },
      relayId,
      agent: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: process.pid,
        processStartTimeMs: startedAtMs,
        spawnToken: 'liveness-test-token'
      }
    }
  }
}

function makeFakeClient(options: {
  instance: string
  startedAtMs: number
  onRelayList: () => Promise<ProviderRelayListResult> | ProviderRelayListResult
}): DaemonClient {
  const raw = {
    protocolVersion: PROTOCOL_VERSION,
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true as const,
      providerRelayKeep: true as const,
      pid: process.pid,
      startedAtMs: options.startedAtMs,
      launchNonce: options.instance
    }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: async (type: string) => (type === 'relayList' ? await options.onRelayList() : {}),
    disconnect: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: complete DaemonClient test stub for unreachable liveness checks.
  return raw as unknown as DaemonClient
}

describe('unreachable daemon start settling only on proven evidence', () => {
  async function loadUnreachable() {
    vi.resetModules()
    const relays = await import('./app-provider-relays')
    const inventory = await import('./provider-relay-launch-inventory')
    const channel = await import('./provider-relay-channel')
    const client = makeFakeClient({
      instance: 'never-connected',
      startedAtMs: 1,
      onRelayList: () => ({ daemonInstance: 'never-connected', relays: [] })
    })
    relays.registerReattachableProviderRelayAgent(AGENT, { provider: PROVIDER })
    relays.installProviderRelayRoute({
      current: async () => client,
      all: async () => [],
      appVersion: '1.4.290',
      idleStopMs: () => null
    })
    return { relays, inventory, channel, client }
  }

  it('keeps a tree-close-unproven root exit unknown while the processes are still live', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const { relays, inventory, channel, client } = await loadUnreachable()
    const instance = 'unreachable-live-start'
    const relay = makeRelay('r-unproven', 'chat-unproven', {
      exit: { code: 0, signal: null },
      treeCloseUnproven: true
    })
    inventory.rememberKeptProviderRelay('chat-unproven', {
      channel: channel.providerRelayChannel(client),
      info: relay,
      daemonInstance: instance
    })
    const record = makeRecord('chat-unproven', instance, relay.relayId, startedAtMs)
    expect(await relays.providerRelayRunLiveness(record)).toBe('unknown')
    expect(inventory.keptProviderRelay('chat-unproven')).toBeDefined()
  })

  it('settles a root exit whose close proved the tree, even with unreachable start', async () => {
    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const { relays, inventory, channel, client } = await loadUnreachable()
    const instance = 'unreachable-proven-start'
    const relay = makeRelay('r-proven', 'chat-proven', {
      exit: { code: 0, signal: null },
      treeCloseProven: true
    })
    inventory.rememberKeptProviderRelay('chat-proven', {
      channel: channel.providerRelayChannel(client),
      info: relay,
      daemonInstance: instance
    })
    const record = makeRecord('chat-proven', instance, relay.relayId, startedAtMs)
    expect(await relays.providerRelayRunLiveness(record)).toBe('gone')
    expect(inventory.keptProviderRelay('chat-proven')).toBeUndefined()
  })

  it('settles an unproven close only when both processes are independently proven gone', async () => {
    const child = spawn(process.execPath, ['-e', 'setImmediate(() => {})'], { stdio: 'ignore' })
    const deadPid = child.pid
    expect(deadPid).toBeGreaterThan(0)
    await new Promise<void>((resolve) => child.on('exit', () => resolve()))

    const startedAtMs = (await readProcessStartTimeMs(process.pid)) ?? 1
    const { relays, inventory, channel, client } = await loadUnreachable()
    const instance = 'unreachable-dead-start'
    const relay = makeRelay('r-dead', 'chat-dead', {
      exit: { code: 0, signal: null },
      treeCloseUnproven: true
    })
    inventory.rememberKeptProviderRelay('chat-dead', {
      channel: channel.providerRelayChannel(client),
      info: relay,
      daemonInstance: instance
    })
    const record: Parameters<typeof relays.providerRelayRunLiveness>[0] = {
      ...makeRecord('chat-dead', instance, relay.relayId, startedAtMs),
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        daemon: { instance, pid: deadPid, startedAtMs },
        relayId: relay.relayId,
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: deadPid,
          processStartTimeMs: startedAtMs,
          spawnToken: 'dead-pid-token'
        }
      }
    }
    expect(await relays.providerRelayRunLiveness(record)).toBe('gone')
    expect(inventory.keptProviderRelay('chat-dead')).toBeUndefined()
  })
})
