import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../daemon/transport/client/daemon-client-listener-registry'
import { PROTOCOL_VERSION } from '../daemon/protocol/daemon-protocol-version'
import type { ProviderRelayInfo } from '../daemon/protocol/daemon-provider-relay-protocol'
import type * as WindowsProcessTable from '../windows/windows-process-table'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { ORCAD_WSL_HOST_ENV } from '../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { isWslGuestProcess } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { settleEndedProviderRelayTree } from './provider-relay-ended-tree-proof'

type Row = { pid: number; ppid: number; name: string; creationTimeMs?: number }

const os = vi.hoisted((): { table: Row[] | null } => ({ table: null }))
const MAC_DAEMON_START_SEC = vi.hoisted(() => 1_700_000_000)

vi.mock('../../shared/process-observation/darwin/libproc-addon', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // Vitest deliberately disables the native addon.
  loadLibprocAddon: () => ({
    readProcessTable: async () => [{ pid: process.pid, startSec: MAC_DAEMON_START_SEC }]
  })
}))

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

// Exited relays with `treeCloseUnproven` (even `treeCloseRetryable: true`) settle as gone in the
// run gate so chats are never wedged, while live relays (`exit: null`) still stay `kept`.
it('treats exited relays with treeCloseUnproven as gone in the run gate while keeping live relays kept', async () => {
  let listed: ProviderRelayInfo = {
    relayId: 'r-evicted',
    chatKey: 'chat-evicted',
    agent: 'claude-evicted-test',
    pid: AGENT_PID,
    spawnedAtMs: AGENT_BORN,
    attached: false,
    exit: { code: 0, signal: null },
    nextSeq: 10,
    ackedSeq: 9,
    pendingCount: 0,
    outputEnded: true,
    treeCloseUnproven: true,
    treeCloseRetryable: true
  }
  const closeCalls: string[] = []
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
    getAuthenticatedConnectionGeneration: () => 1,
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: async (type: string, payload?: { relayId?: string }) => {
      if (type === 'relayList') {
        return { daemonInstance: INSTANCE, relays: [listed] }
      }
      if (type === 'relayClose' && payload?.relayId) {
        closeCalls.push(payload.relayId)
      }
      return { closed: false }
    },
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

  // Exited relay with treeCloseUnproven + treeCloseRetryable settles as gone immediately.
  expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')
  expect(closeCalls).toContain('r-evicted')

  // Exited relay with treeCloseUnproven and non-retryable also settles as gone.
  listed = { ...listed, exit: { code: null, signal: 'SIGTERM' }, treeCloseRetryable: undefined }
  expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('gone')

  // Live relay (`exit: null`) still blocks as `kept` (single-writer root guard).
  listed = { ...listed, exit: null, treeCloseUnproven: undefined, treeCloseRetryable: undefined }
  expect(await relays.providerRelayRunLiveness(record, { fresh: true })).toBe('kept')

  // Direct Windows process-tree proof helper still distinguishes live descendants from exited ones.
  const unproven: ProviderRelayInfo = {
    ...listed,
    exit: { code: null, signal: 'SIGTERM' },
    treeCloseUnproven: true
  }
  const proveWindows = async (table: Row[] | null): Promise<boolean> => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    os.table = table
    const settled = await settleEndedProviderRelayTree(
      unproven,
      record.lastRunPlacement.agent,
      1_000
    )
    return settled.treeCloseUnproven === true
  }
  const child: Row = { pid: 9_001, ppid: AGENT_PID, name: 'node.exe', creationTimeMs: 1_001 }
  const reused: Row[] = [
    { pid: AGENT_PID, ppid: 4, name: 'svchost.exe', creationTimeMs: 6_000 },
    { pid: 9_002, ppid: AGENT_PID, name: 'conhost.exe', creationTimeMs: 6_001 }
  ]
  expect({
    'the agent itself still runs': await proveWindows([SELF, AGENT]),
    'a process it started still runs': await proveWindows([SELF, child]),
    'a child of unknown age': await proveWindows([SELF, { ...child, creationTimeMs: undefined }]),
    'the table is unreadable': await proveWindows(null),
    'nothing of it runs': await proveWindows([SELF]),
    'only a later holder of its pid runs': await proveWindows([SELF, ...reused])
  }).toEqual({
    'the agent itself still runs': true,
    'a process it started still runs': true,
    'a child of unknown age': true,
    'the table is unreadable': true,
    'nothing of it runs': false,
    'only a later holder of its pid runs': false
  })
})

it.skipIf(
  (realPlatform !== 'darwin' && realPlatform !== 'linux') ||
    (realPlatform === 'linux' && (process.env[ORCAD_WSL_HOST_ENV] === '1' || isWslGuestProcess()))
)(
  'settles only an allowed exit with an empty POSIX process group on the answering host',
  async () => {
    const startedAtMs =
      realPlatform === 'darwin'
        ? MAC_DAEMON_START_SEC * 1000
        : await readProcessStartTimeMs(process.pid)
    if (startedAtMs === null) {
      throw new Error('Test daemon start time is unavailable')
    }
    const client = {
      getDaemonIdentity: () => ({ pid: process.pid, startedAtMs, launchNonce: INSTANCE }),
      getAuthenticatedConnectionGeneration: () => 1
    }
    const startGroup = () =>
      spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
        detached: true,
        stdio: 'ignore'
      })
    const supervisor = startGroup()
    const provider = startGroup()
    const supervisorExit = once(supervisor, 'exit')
    const providerExit = once(provider, 'exit')
    const wrapper = spawn('/bin/sh', ['-c', 'sleep 60 &'], { detached: true, stdio: 'ignore' })
    const wrapperExit = once(wrapper, 'exit')
    try {
      await Promise.all([once(supervisor, 'spawn'), once(provider, 'spawn')])
      const pid = supervisor.pid!
      const info: ProviderRelayInfo = {
        relayId: 'r-posix',
        chatKey: 'chat-posix',
        agent: 'claude',
        pid,
        spawnedAtMs: AGENT_BORN,
        attached: false,
        exit: { code: 0, signal: null },
        nextSeq: 1,
        ackedSeq: 0,
        pendingCount: 0,
        treeCloseUnproven: true
      }
      const agent = { pid, processStartTimeMs: info.spawnedAtMs, hostId: LOCAL_EXECUTION_HOST_ID }
      const source = { client, instance: INSTANCE }
      const settle = (exit = info.exit, listingSource = source, root = pid) =>
        settleEndedProviderRelayTree(
          { ...info, pid: root, exit },
          { ...agent, pid: root },
          3_000,
          listingSource
        )

      expect((await settle()).treeCloseUnproven).toBe(true)
      supervisor.kill('SIGKILL')
      await supervisorExit
      process.kill(-provider.pid!, 0)
      expect((await settle({ code: null, signal: 'SIGKILL' })).treeCloseUnproven).toBe(true)
      expect((await settle({ code: 1, signal: null })).treeCloseUnproven).toBe(true)
      provider.kill('SIGKILL')
      await providerExit

      expect(
        (await settle(info.exit, { client, instance: 'other-daemon' })).treeCloseUnproven
      ).toBe(true)
      const wrongStart = {
        ...client,
        getDaemonIdentity: () => ({
          ...client.getDaemonIdentity(),
          startedAtMs: startedAtMs - 60_000
        })
      }
      expect((await settle(info.exit, { ...source, client: wrongStart })).treeCloseUnproven).toBe(
        true
      )
      // A launcher script can exit and leave the agent it started in its group.
      await wrapperExit
      expect(() => process.kill(wrapper.pid!, 0)).toThrow('ESRCH')
      process.kill(-wrapper.pid!, 0)
      expect((await settle(info.exit, source, wrapper.pid!)).treeCloseUnproven).toBe(true)

      const signal = vi.spyOn(process, 'kill')
      try {
        for (const code of ['EPERM', 'EINVAL']) {
          signal.mockImplementationOnce(() => {
            throw Object.assign(new Error(code), { code })
          })
          expect((await settle()).treeCloseUnproven).toBe(true)
        }
      } finally {
        signal.mockRestore()
      }
      const exits = [
        { code: 0, signal: null },
        { code: 127, signal: null },
        { code: 1, signal: null },
        { code: null, signal: 'SIGTERM' },
        { code: null, signal: 'SIGINT' },
        { code: null, signal: 'SIGHUP' },
        { code: null, signal: 'SIGKILL' },
        { code: null, signal: 'SIGABRT' },
        { code: null, signal: 'SIGSEGV' },
        { code: null, signal: 'SIGUSR2' }
      ]
      expect(
        await Promise.all(exits.map(async (exit) => (await settle(exit)).treeCloseUnproven))
      ).toEqual([
        undefined,
        undefined,
        true,
        undefined,
        undefined,
        undefined,
        true,
        true,
        true,
        true
      ])
      if (realPlatform === 'linux') {
        vi.stubEnv('WSL_DISTRO_NAME', 'test-wsl')
        try {
          expect(
            (await settle(info.exit, { ...source, client: { ...client } })).treeCloseUnproven
          ).toBe(true)
        } finally {
          vi.unstubAllEnvs()
        }
      }
    } finally {
      supervisor.kill('SIGKILL')
      provider.kill('SIGKILL')
      try {
        process.kill(-wrapper.pid!, 'SIGKILL')
      } catch {}
      await Promise.allSettled([supervisorExit, providerExit, wrapperExit])
    }
  }
)
