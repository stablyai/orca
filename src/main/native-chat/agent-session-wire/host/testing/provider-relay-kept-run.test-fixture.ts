import type { TestDaemon } from '../../../../provider-relay/daemon-ownership-journal.test-fixture'
import { spawn, spawnSync } from 'node:child_process'
import type { DaemonClient } from '../../../../daemon/transport/client/daemon-client'
import { DaemonClientListeners } from '../../../../daemon/transport/client/daemon-client-listener-registry'
import type { ProviderRelayInfo } from '../../../../daemon/protocol/daemon-provider-relay-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

// A relayed run's records, daemon starts and agent processes, for tests of whether it may still run.

export const SESSION = 'chat-with-held-approval'
export const INSTANCE = 'daemon-start-a'

export const relay = (
  relayId: string,
  exit: ProviderRelayInfo['exit'] = null
): ProviderRelayInfo => ({
  relayId,
  chatKey: SESSION,
  agent: 'codex-test',
  pid: process.pid,
  spawnedAtMs: 1,
  attached: false,
  exit,
  nextSeq: 20,
  ackedSeq: 18,
  pendingCount: 1
})

/**
 * A daemon start whose listing answers what `relays()` returns; null never answers, and 'busy'
 * refuses (an unanswered listing as its timeout ends it).
 */
export function daemon(
  instance: string,
  relays: () => ProviderRelayInfo[] | null | 'busy',
  requests: string[] = [],
  /** The daemon process the client reaches, and the socket and token it reaches it by. */
  at?: TestDaemon
) {
  const client = {
    socketPath: at?.socketPath,
    tokenPath: at?.tokenPath,
    protocolVersion: at?.protocolVersion,
    getDaemonIdentity: () => ({
      providerRelay: true,
      pid: at?.pid ?? 1,
      startedAtMs: 1,
      launchNonce: instance
    }),
    ensureConnectedWithin: async () => {},
    onEvent: () => () => {},
    onDisconnected: () => () => {},
    connectedListeners: new DaemonClientListeners<() => void>(),
    request: (type: string) => {
      requests.push(type)
      if (type !== 'relayList') {
        return Promise.resolve({})
      }
      const listed = relays()
      if (listed === 'busy') {
        return Promise.reject(new Error('relayList timed out'))
      }
      return listed
        ? Promise.resolve({ relays: listed, daemonInstance: instance })
        : new Promise(() => {})
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the liveness reads only these members
  return client as unknown as DaemonClient
}

export const identity = (pid: number) => ({
  hostId: LOCAL_EXECUTION_HOST_ID,
  pid,
  processStartTimeMs: null,
  spawnToken: 'kept-agent-token'
})

export const relayed = (daemonPid: number, agentPid: number, instance = INSTANCE) => ({
  fence: 3,
  kind: 'relayed' as const,
  relayId: 'r-1',
  daemon: { instance, pid: daemonPid, startedAtMs: 1 },
  agent: identity(agentPid)
})

export const chat = (lastRunPlacement?: unknown) => ({
  sessionId: SESSION,
  provider: 'codex',
  location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
  ...(lastRunPlacement ? { lastRunPlacement } : {})
})

/** A running agent that carries its spawn token, as a relayed agent does. */
export function liveAgent() {
  const agent = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
    env: { ...process.env, [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: 'kept-agent-token' }
  })
  if (agent.pid === undefined) {
    throw new Error('no child pid')
  }
  return { pid: agent.pid, agent }
}

export function exitedPid(): number {
  const pid = spawnSync(process.execPath, ['-e', '0']).pid
  if (pid === undefined) {
    throw new Error('no child pid')
  }
  return pid
}
