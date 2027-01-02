import * as fs from 'node:fs/promises'
import { spawnProcess } from '@orca/process-host'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeSpawnedChild } from '#shared/__fixtures__/fake-spawned-child'
import * as ps from '#shared/process-observation/darwin/libproc-process-table'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import * as spawn from '../../../provider-process/provider-process-spawn'
import { provenGone } from '../../../provider-relay/provider-relay-exit-probes'
import type { ProviderProcessRow } from '../../../provider-process/provider-process-row-read'
import type * as InstallSiblingRequire from '#shared/runtime/install-sibling-require'
import {
  type AgentSessionProcessProbeDeps,
  bindDescendantCaller,
  probeAgentSessionProcessIdentities,
  probeAgentSessionProcessIdentity
} from './agent-session-process-identity-probe'

vi.mock('node:fs/promises', { spy: true })
const { requireNative } = vi.hoisted(() => ({ requireNative: vi.fn() }))
vi.mock('#shared/runtime/install-sibling-require', async (importOriginal) => ({
  ...(await importOriginal<typeof InstallSiblingRequire>()),
  installSiblingRequire: () => requireNative
}))
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

const start = 'Thu Sep  3 16:02:01 2026'
const owner = { hostId: 'local', pid: 42, processStartTimeMs: Date.parse(start), spawnToken: 'abc' }

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
  vi.mocked(fs.readFile).mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it.skipIf(process.platform !== 'linux')(
  'binds a caller to its live host rather than a sibling process',
  async () => {
    const child = spawnProcess({
      program: process.execPath,
      args: ['-e', 'process.stdin.resume()'],
      stdio: ['pipe', 'ignore', 'ignore']
    })
    const closed = once(child, 'close')
    try {
      await once(child, 'spawn')
      const check = await bindDescendantCaller(process.pid)
      await expect(check(child.pid!)).resolves.toBe(true)
      await expect(check(process.pid)).resolves.toBe(false)
      child.stdin?.end()
      await closed
      await expect(check(child.pid!)).resolves.toBe(false)
    } finally {
      child.stdin?.end()
      await closed
    }
  }
)

function darwinTable(states: string[], firstPid = 42, startedAt = start): void {
  vi.spyOn(ps, 'runPsInProcess').mockImplementation(async (args) => ({
    code: 0,
    signal: null,
    timedOut: false,
    stderr: '',
    stdout: states
      .map((stat, i) =>
        [
          args[1].includes('pid=') ? firstPid + i : '',
          args[1].includes('stat=') ? stat : '',
          startedAt
        ].join(' ')
      )
      .join('\n')
  }))
}

it('distinguishes exiting owners from sleepers, stopped processes, reused PIDs and missing state', async () => {
  const states = ['UEs', 'Z+', 'U', 'T', '', 'SEs']
  darwinTable(states)
  const identities = states.map((_, i) => ({ ...owner, pid: 42 + i }))
  identities[5].processStartTimeMs -= 60_000
  const deps: AgentSessionProcessProbeDeps = { platform: 'darwin', isPidPresent: () => true }
  expect(await probeAgentSessionProcessIdentities({ identities, deps })).toEqual([
    { outcome: 'exit-observed' },
    { outcome: 'exit-observed' },
    { outcome: 'identity-matched', matchedOn: ['process-start-time'] },
    { outcome: 'identity-matched', matchedOn: ['process-start-time'] },
    expect.objectContaining({ outcome: 'indeterminate' }),
    { outcome: 'identity-mismatch', field: 'process-start-time' }
  ])
  darwinTable(['UEs'])
  const identity = { ...owner, processStartTimeMs: owner.processStartTimeMs + 1_000 }
  expect(await probeAgentSessionProcessIdentity({ identity, deps })).toEqual({
    outcome: 'exit-observed'
  })
  vi.mocked(ps.runPsInProcess).mockRejectedValueOnce(new Error('process table unavailable'))
  expect(await probeAgentSessionProcessIdentity({ identity, deps })).toMatchObject({
    outcome: 'indeterminate'
  })
})

it.runIf(process.platform === 'darwin')(
  'accepts a kernel exit for a relay whose PID is still present',
  async () => {
    darwinTable(['RE'], process.pid)
    expect(await provenGone({ ...owner, pid: process.pid }, false)).toBe(true)
  }
)

it('only retires dead Linux writers, even when comm contains parentheses', async () => {
  const states = ['Z', 'X', 'x', 'D', 'T', 'Z']
  vi.mocked(fs.readFile).mockImplementation(async (path) => {
    if (path === '/proc/stat') {
      return 'btime 1000\n'
    }
    const pid = Number(String(path).split('/')[2])
    const threads = pid === 47 ? 2 : 1
    return `${pid} (a ) name) ${states[pid - 42]} 1 1 1 0 -1 0 0 0 0 0 0 0 0 0 20 0 ${threads} 0 200 0`
  })
  const probes = await probeAgentSessionProcessIdentities({
    identities: states.map((_, i) => ({ ...owner, pid: 42 + i, processStartTimeMs: 1_002_000 })),
    deps: { platform: 'linux', isPidPresent: () => true }
  })
  expect(probes.map((probe) => probe.outcome)).toEqual([
    'exit-observed',
    'exit-observed',
    'exit-observed',
    'identity-matched',
    'identity-matched',
    'identity-matched'
  ])
})

it.each([
  { stage: 'running', unproven: 'live', tree: null },
  { stage: 'bootstrapping', unproven: 'unverifiable', tree: 'unverifiable' }
])(
  'retires only its own exiting $stage writer after an unproven stop, without inventing a wait status or tree exit',
  async ({ stage, unproven, tree }) => {
    vi.useFakeTimers()
    const leader: ProviderProcessRow = {
      pid: 42,
      ppid: 1,
      pgid: 42,
      startedAt: `microsecond:${owner.processStartTimeMs / 1_000}:250999`,
      startResolution: 'microsecond'
    }
    const child = Object.assign(createFakeSpawnedChild(42), {
      ownership: { identity: { pgid: 42, leader, watcher: leader } }
    })
    child.kill.mockReturnValue(false)
    if (stage === 'bootstrapping') {
      // The direct launcher publishes the leader's identity before it exposes a pid.
      Reflect.deleteProperty(child, 'pid')
    }
    vi.spyOn(spawn, 'spawnProviderProcess').mockReturnValue(child)
    const managed = spawnManagedProviderProcess(
      { command: 'agent', args: [] },
      { site: 'test', platform: 'darwin', ownerExecutable: 'owner' }
    )
    vi.spyOn(process, 'kill').mockReturnValue(true)
    const close = async (state: string, startedAt = start) => {
      darwinTable([state], 42, startedAt)
      const closed = managed.close()
      await vi.runAllTimersAsync()
      return closed
    }
    expect((await close('U')).root).toBe(unproven)
    expect((await close('')).root).toBe(unproven)
    expect((await close('UEs', 'Thu Sep  3 16:03:01 2026')).root).toBe(unproven)
    expect(await close('UEs')).toEqual({ root: 'exited', tree })
    expect(managed.rootVerdict).toBe('exited')
    expect(managed.exitStatus).toMatchObject({ code: null, signal: null, outcomeLost: true })
    expect(managed.rootExitObserved).toBe(false)
  }
)

it('proves an EPERM Windows PID gone only when a complete process table omits it', async () => {
  const pid = process.pid + 1
  const self = { pid: process.pid, ppid: 1, name: 'node.exe' }
  const tables: unknown[] = [[self], [self, { pid, ppid: 1, name: 'owner.exe' }], new Error('x')]
  const native = {
    ProcessDataFlag: { None: 0, CommandLine: 2, CreationTime: 4 },
    supportedProcessDataFlags: 4,
    getSnapshotProcessCreationTime: (): number | undefined => undefined,
    getAllProcesses: (callback: (rows: unknown) => void) => callback(tables.shift() ?? [self])
  }
  requireNative.mockReturnValue(native)
  Object.defineProperty(process, 'platform', { value: 'win32' })
  vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' })
  })
  const probe = () =>
    probeAgentSessionProcessIdentity({
      identity: { hostId: 'host', pid, processStartTimeMs: null, spawnToken: '' }
    }).then((result) => result.outcome)

  expect(await probe()).toBe('pid-absent')
  // Listed, unreadable, and an addon that cannot reject truncated walks all stay unproven.
  expect(await probe()).toBe('indeterminate')
  expect(await probe()).toBe('indeterminate')
  Reflect.deleteProperty(native, 'getSnapshotProcessCreationTime')
  expect(await probe()).toBe('indeterminate')
})
