import { afterEach, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type * as WindowsProcessTable from '../windows/windows-process-table'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'

type Row = { pid: number; ppid: number; name: string; creationTimeMs?: number }

const os = vi.hoisted((): { table: Row[] | null } => ({ table: null }))

vi.mock('../windows/windows-process-table', async (importOriginal) => ({
  ...(await importOriginal<typeof WindowsProcessTable>()),
  readWindowsProcessIdentityTableFresh: async () => {
    if (!os.table) {
      throw new Error('windows process table timed out')
    }
    return os.table
  }
}))

const INSTANCE = 'daemon-from-an-older-build'
const AGENT_PID = 67_004
const AGENT_BORN = 1_000
const SELF: Row = { pid: process.pid, ppid: 1, name: 'orca.exe', creationTimeMs: 1 }
const AGENT: Row = {
  pid: AGENT_PID,
  ppid: SELF.pid,
  name: 'claude.exe',
  creationTimeMs: AGENT_BORN
}
const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  os.table = null
})

// #58044: a daemon kept across an app update lists the agent it force-closed as exited but
// `treeCloseUnproven` for its whole life, and every later send was refused as "may still be running".
it('ends an exited run its daemon can never prove only once nothing the agent started still runs', async () => {
  // What a pre-fix daemon answers after its taskkill failed: exited, unproven, close never proves.
  let listed: ProviderRelayInfo = {
    relayId: 'r-evicted',
    chatKey: 'chat-evicted',
    agent: 'claude-evicted-test',
    pid: AGENT_PID,
    spawnedAtMs: AGENT_BORN,
    attached: false,
    exit: { code: null, signal: 'SIGTERM' },
    nextSeq: 10,
    ackedSeq: 9,
    pendingCount: 0,
    outputEnded: true,
    treeCloseUnproven: true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements only the DaemonClient calls a liveness ask makes.
  const client = {
    protocolVersion: PROTOCOL_VERSION,
    isConnected: () => true,
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true as const,
      pid: process.pid,
      startedAtMs: 1,
      launchNonce: INSTANCE
    }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: async (type: string) =>
      type === 'relayList' ? { daemonInstance: INSTANCE, relays: [listed] } : { closed: false },
    disconnect: () => {}
  } as unknown as DaemonClient

  vi.resetModules()
  const relays = await import('./app-provider-relays')
  relays.registerReattachableProviderRelayAgent('claude-evicted-test', { provider: 'claude' })
  relays.installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: '1.4.292',
    idleStopMs: () => null
  })
  const record = {
    sessionId: 'chat-evicted',
    provider: 'claude',
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: {
      fence: 1,
      kind: 'relayed' as const,
      daemon: { instance: INSTANCE, pid: process.pid, startedAtMs: 1 },
      relayId: 'r-evicted',
      agent: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        pid: AGENT_PID,
        processStartTimeMs: AGENT_BORN,
        spawnToken: 'evicted-test-token'
      }
    }
  }
  const verdict = async (platform: NodeJS.Platform, table: Row[] | null): Promise<string> => {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    os.table = table
    return relays.providerRelayRunLiveness(record, { fresh: true })
  }
  const child: Row = { pid: 9_001, ppid: AGENT_PID, name: 'node.exe', creationTimeMs: 1_001 }
  // A later process took the agent's pid and started a child of its own.
  const reused: Row[] = [
    { pid: AGENT_PID, ppid: 4, name: 'svchost.exe', creationTimeMs: 6_000 },
    { pid: 9_002, ppid: AGENT_PID, name: 'conhost.exe', creationTimeMs: 6_001 }
  ]

  expect({
    'the agent itself still runs': await verdict('win32', [SELF, AGENT]),
    'a process it started still runs': await verdict('win32', [SELF, child]),
    'a child of unknown age': await verdict('win32', [
      SELF,
      { ...child, creationTimeMs: undefined }
    ]),
    'the table is unreadable': await verdict('win32', null),
    "off Windows a dead agent's children don't show": await verdict('linux', [SELF]),
    'nothing of it runs': await verdict('win32', [SELF]),
    'only a later holder of its pid runs': await verdict('win32', [SELF, ...reused])
  }).toEqual({
    'the agent itself still runs': 'kept',
    'a process it started still runs': 'kept',
    'a child of unknown age': 'kept',
    'the table is unreadable': 'kept',
    "off Windows a dead agent's children don't show": 'kept',
    'nothing of it runs': 'gone',
    'only a later holder of its pid runs': 'gone'
  })

  // A daemon that still watches the tree's processes decides alone, whatever this host shows.
  listed = { ...listed, treeCloseRetryable: true }
  expect(await verdict('win32', [SELF])).toBe('kept')
  // And an agent its daemon still runs is never this check's to end.
  listed = { ...listed, exit: null, treeCloseUnproven: undefined, treeCloseRetryable: undefined }
  expect(await verdict('win32', [SELF])).toBe('kept')
})
