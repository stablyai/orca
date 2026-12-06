import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import type { PassThrough } from 'node:stream'
import { expect } from 'vitest'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { withRestartByProof } from '../../shared/agent-session/lifecycle/agent-session-run-placement'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { ProviderProcessCloseResult } from '../provider-process/provider-process-close'
import { readProcessStartTimeMs } from '../runtime/agent-session/ownership/agent-session-process-identity-probe'
import {
  KeptProviderRelayUnreachableError,
  installProviderRelayRunGate,
  launchRelayedProviderProcess,
  providerRelayRunLiveness,
  registerReattachableProviderRelayAgent,
  type ProviderRelayRunRecord
} from './app-provider-relays'
import { startTestDaemon } from './daemon-ownership-journal.test-fixture'
import { installProviderRelayRecords } from './provider-relay-placed-records'
import {
  chatKeys,
  cleanupTestRelayHosts,
  createTestHost,
  spawnTestRelay
} from './provider-relay-host.test-fixture'

// A daemon that lost its process table before an agent exited can never prove the agent's
// descendants closed: it answers every close this way and keeps the ended relay listed for good.
const NEVER_PROVEN: ProviderProcessCloseResult = { root: 'exited', tree: 'unverifiable' }

type TestAgent = { pid: number; processStartTimeMs: number | null }

const groups: number[] = []

/** A process that already exited and led no group: nothing of the agent is left. */
export function goneAgent(): TestAgent {
  return { pid: spawnSync(process.execPath, ['-e', '']).pid, processStartTimeMs: 1 }
}

/** This test process: it still answers to the recorded pid and start time. */
export async function liveAgent(): Promise<TestAgent> {
  return { pid: process.pid, processStartTimeMs: (await readProcessStartTimeMs(process.pid)) ?? 1 }
}

/**
 * A live process under the recorded pid. `recordedMsFromStart`: how far the start time the run
 * recorded lies from the process's real one (0: the same process as far as the clock tells).
 */
export async function liveProcessRecorded(
  recordedMsFromStart: number,
  env: NodeJS.ProcessEnv = {}
): Promise<TestAgent> {
  const other = spawn('sleep', ['60'], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, ...env }
  })
  if (other.pid === undefined) {
    throw new Error('no agent pid')
  }
  groups.push(other.pid)
  const startedAt = await readProcessStartTimeMs(other.pid)
  if (startedAt === null) {
    throw new Error('no start time for the live process')
  }
  return { pid: other.pid, processStartTimeMs: startedAt + recordedMsFromStart }
}

/**
 * A live process that carries another run's spawn token under the recorded pid and start time:
 * where a token can be read back, the probe takes the mismatch for an exit.
 */
export const liveAgentWithAnotherToken = (): Promise<TestAgent> =>
  liveProcessRecorded(0, { [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: 'another-run' })

/** An agent that exited while a process it started stays in the group it led. */
export async function agentWithGroupSurvivor(): Promise<TestAgent> {
  const leader = spawn('sh', ['-c', 'sleep 60 & exit 0'], { detached: true, stdio: 'ignore' })
  if (leader.pid === undefined) {
    throw new Error('no leader pid')
  }
  groups.push(leader.pid)
  await once(leader, 'exit')
  return { pid: leader.pid, processStartTimeMs: 1 }
}

/**
 * A Claude chat whose last agent its own daemon start lists as ended, with the tree close
 * unproven. The daemon is a live process launched for the app's runtime folder under the nonce,
 * pid and start time the run recorded (`launchedAs`: under the nonce it makes of that one;
 * `protocolVersion`: as a daemon of that protocol), and the chat's run gate is the app's own
 * liveness read of that record.
 */
export async function endedUnprovenRun(
  name: string,
  agent: TestAgent,
  chatKey = `chat-${name}-${randomUUID()}`,
  launchedAs: (nonce: string) => string = (nonce) => nonce,
  protocolVersion?: number
) {
  registerReattachableProviderRelayAgent('claude-code', { provider: 'claude', endsWithGroup: true })
  chatKeys.push(chatKey)
  const instance = `daemon-start-${name}-${randomUUID()}`
  /** The input and the output of each agent the daemon started, oldest first. */
  const inputs: PassThrough[] = []
  const outputs: PassThrough[] = []
  const rig = await createTestHost({
    prefix: `orca-relay-${name}-`,
    instance,
    agentPid: agent.pid,
    closeResults: Array.from({ length: 16 }, () => NEVER_PROVEN),
    onCreated: (stdout, stdin) => {
      inputs.push(stdin)
      outputs.push(stdout)
    }
  })
  const relayId = await spawnTestRelay(rig.host, rig.dir, chatKey)
  await expect(rig.host.close(relayId, undefined)).resolves.toBe(false)
  expect(rig.host.list([relayId]).relays[0]).toMatchObject({
    attached: false,
    treeCloseUnproven: true
  })
  expect(rig.host.list([relayId]).relays[0].exit).not.toBeNull()
  const daemon = await startTestDaemon(launchedAs(instance), protocolVersion)
  const startedAtMs = (await readProcessStartTimeMs(daemon.pid)) ?? 1
  rig.setDaemonProcess(daemon)
  rig.setStartedAtMs(startedAtMs)
  /** Where the run recorded it ran. */
  const placement = {
    fence: 1,
    kind: 'relayed' as const,
    relayId,
    daemon: { instance, pid: daemon.pid, startedAtMs },
    agent: { hostId: LOCAL_EXECUTION_HOST_ID, ...agent, spawnToken: `tok-${name}` }
  }
  const record: ProviderRelayRunRecord = {
    sessionId: chatKey,
    provider: 'claude',
    location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
    lastRunPlacement: placement
  }
  installProviderRelayRunGate((key, purpose) =>
    key === chatKey
      ? providerRelayRunLiveness(record, { fresh: true, ...purpose })
      : Promise.resolve('gone')
  )
  // The chat's record, as the session host keeps it: a start admitted on proof is marked there.
  installProviderRelayRecords({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay reads only the run placement and owner of a record.
    get: (key) => (key === chatKey ? (record as unknown as AgentSessionRecord) : null),
    list: () => [],
    markRestartByProof: async (_key, marked) => {
      record.lastRunPlacement = withRestartByProof(record, marked).lastRunPlacement
    }
  })
  // Claude's opener: a reattach-only launch first, then the spawn.
  const launch = (only: 'reattach' | 'spawn') =>
    launchRelayedProviderProcess(
      { command: '/usr/bin/claude', args: [], cwd: rig.dir },
      { chatKey, markers: { agent: 'claude-code', markers: [] }, only }
    )
  const refused = async (): Promise<void> => {
    rig.calls.length = 0
    await expect(launch('reattach')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    await expect(launch('spawn')).rejects.toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(rig.calls).not.toContain('relaySpawn')
    expect(rig.calls).not.toContain('relayAttach')
  }
  return { ...rig, chatKey, relayId, record, placement, launch, refused, inputs, outputs, daemon }
}

/** Ends what the runs above left: surviving groups, relay hosts and the run gate. */
export async function cleanupEndedUnprovenRuns(): Promise<void> {
  for (const pgid of groups.splice(0)) {
    try {
      process.kill(-pgid, 'SIGKILL')
    } catch {
      // Already gone.
    }
  }
  installProviderRelayRecords(null)
  await cleanupTestRelayHosts()
}
