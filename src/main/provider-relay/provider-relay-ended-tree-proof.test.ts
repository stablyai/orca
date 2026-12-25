import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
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
const AGENT_BORN = 1_000
const realPlatform = process.platform

afterEach(() => {
  Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
  os.table = null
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
