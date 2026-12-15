import * as fs from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeSpawnedChild } from '../../../../shared/__fixtures__/fake-spawned-child'
import * as ps from '../../../../shared/process-observation/darwin/libproc-process-table'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import * as spawn from '../../../provider-process/provider-process-spawn'
import { provenGone } from '../../../provider-relay/provider-relay-exit-probes'
import {
  type AgentSessionProcessProbeDeps,
  probeAgentSessionProcessIdentities,
  probeAgentSessionProcessIdentity
} from './agent-session-process-identity-probe'

vi.mock('node:fs/promises', { spy: true })

const start = 'Thu Sep  3 16:02:01 2026'
const owner = { hostId: 'local', pid: 42, processStartTimeMs: Date.parse(start), spawnToken: 'abc' }

afterEach(() => {
  vi.mocked(fs.readFile).mockReset()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function darwinTable(states: string[], firstPid = 42): void {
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
          start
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

it('retires a held writer after an unproven stop without inventing a wait status or tree exit', async () => {
  vi.useFakeTimers()
  const child = Object.assign(createFakeSpawnedChild(42), { writerPid: 42 })
  child.kill.mockReturnValue(false)
  vi.spyOn(spawn, 'spawnProviderProcess').mockReturnValue(child)
  const managed = spawnManagedProviderProcess(
    { command: 'agent', args: [] },
    { site: 'test', platform: 'darwin', ownerExecutable: 'owner' }
  )
  darwinTable(['U'])
  const first = managed.close()
  await vi.runAllTimersAsync()
  expect((await first).root).toBe('live')
  darwinTable(['UEs'])
  const retry = managed.close()
  await vi.runAllTimersAsync()
  expect(await retry).toEqual({ root: 'exited', tree: null })
  expect(managed.rootVerdict).toBe('exited')
  expect(managed.exitStatus).toMatchObject({ code: null, signal: null, outcomeLost: true })
  expect(managed.rootExitObserved).toBe(false)
})
