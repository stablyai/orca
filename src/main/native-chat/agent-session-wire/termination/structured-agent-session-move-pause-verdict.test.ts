import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionOwnerProbe } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../host/testing/structured-agent-session-host-test-data.test-fixture'
import { judgeStructuredAgentSessionMovePause } from './structured-agent-session-move-pause-verdict'

const PID_ONLY: AgentSessionOwnerProbe = { outcome: 'indeterminate', reason: 'pid present only' }
const SAME_PROCESS: AgentSessionOwnerProbe = {
  outcome: 'identity-matched',
  matchedOn: ['process-start-time']
}
const GONE: AgentSessionOwnerProbe = { outcome: 'pid-absent' }

let rig: QueuedMessageTestRig | undefined
let probe: AgentSessionOwnerProbe
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** A chat whose app crashed mid-turn, as the next app run loads it. */
async function crashedChat(hasOpenDispatch = () => false): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => probe,
    hostDeps: { hasOpenDispatch }
  })
  await rig.workingSend()
  await rig.crashRestartHostFromDisk()
  return rig
}
const sleep = (current: QueuedMessageTestRig, projectMove: boolean) =>
  current.host.sleepWorkspace(
    current.store.getConversation(SESSION)!.location.workspaceId,
    false,
    undefined,
    undefined,
    projectMove
  )
const refused = (moveRefusal: string) => ({
  stoppedSessionIds: [],
  failures: [{ sessionId: SESSION, reason: 'stop-unverifiable', moveRefusal }]
})

describe("a project move's pause of a crashed chat", () => {
  it('takes a claim given up without proof only once a later app run loads it', async () => {
    probe = PID_ONLY
    const current = await crashedChat()
    await current.store.reconcileOnRestart({ probe: async () => probe, now: NOW })
    await current.host.collaboratorsForTests().runtimeState.resolveRecovery(SESSION)
    await expect(sleep(current, true)).resolves.toEqual(refused('chat_released_this_run'))

    await current.crashRestartHostFromDisk()
    await expect(sleep(current, true)).resolves.toEqual({
      stoppedSessionIds: [SESSION],
      unprovenSessionIds: [SESSION]
    })
    // Ordinary Sleep stays strict.
    await expect(sleep(current, false)).resolves.toEqual({
      stoppedSessionIds: [],
      failures: [{ sessionId: SESSION, reason: 'stop-unverifiable' }]
    })
  })

  it('refuses a claim given up without proof while the chat has unfinished work', async () => {
    probe = PID_ONLY
    let unfinished = false
    const current = await crashedChat(() => unfinished)
    await current.store.reconcileOnRestart({ probe: async () => probe, now: NOW })
    await current.host.collaboratorsForTests().runtimeState.resolveRecovery(SESSION)
    await current.crashRestartHostFromDisk()
    unfinished = true
    await expect(sleep(current, true)).resolves.toEqual(refused('chat_unverifiable'))
  })

  it('goes by the recorded process while there is one', async () => {
    probe = SAME_PROCESS
    const current = await crashedChat()
    await expect(sleep(current, true)).resolves.toEqual(refused('chat_running'))
    probe = PID_ONLY
    await expect(sleep(current, true)).resolves.toEqual(refused('chat_unverifiable'))
    probe = GONE
    await expect(sleep(current, false)).resolves.toMatchObject({ stoppedSessionIds: [] })
    await expect(sleep(current, true)).resolves.toEqual({ stoppedSessionIds: [SESSION] })
  })
})

describe('judging a chat whose claim an earlier app run gave up', () => {
  const agent = { hostId: 'local', pid: 7, processStartTimeMs: 1, spawnToken: 'token' }
  const relayed = {
    fence: 1,
    kind: 'relayed' as const,
    relayId: 'relay',
    daemon: { instance: 'daemon', pid: 8, startedAtMs: 1 },
    agent
  }

  async function judge(
    over: {
      record?: Partial<AgentSessionRecord> | null
      starting?: boolean
      owned?: boolean
      agentProbe?: AgentSessionOwnerProbe
    } = {}
  ) {
    probe = PID_ONLY
    const current = await crashedChat()
    await current.store.reconcileOnRestart({ probe: async () => probe, now: NOW })
    await current.host.collaboratorsForTests().runtimeState.resolveRecovery(SESSION)
    await current.crashRestartHostFromDisk()
    const record = current.store.getRecord(SESSION)!
    return judgeStructuredAgentSessionMovePause(
      {
        store: {
          getRecord: () => (over.record === null ? null : { ...record, ...over.record }),
          replacedRuntime: current.store.replacedRuntime
        },
        adapter: { hasOwnedAcquisition: () => over.owned === true },
        sessions: current.host.collaboratorsForTests().sessions,
        starting: () => over.starting === true,
        probeRecord: async ({ lease }) =>
          lease.ownerProcess?.pid === agent.pid ? (over.agentProbe ?? PID_ONLY) : PID_ONLY
      },
      SESSION
    )
  }

  it('refuses one this build cannot read, or that is starting here', async () => {
    await expect(judge({ record: null })).resolves.toEqual({
      paused: false,
      refusal: 'chat_unreadable'
    })
    await expect(judge({ starting: true })).resolves.toMatchObject({ refusal: 'chat_running' })
    await expect(judge({ owned: true })).resolves.toMatchObject({ refusal: 'chat_running' })
  })

  it('needs proof for an agent the terminal host may have kept running', async () => {
    const record = { lastRunPlacement: relayed }
    await expect(judge({ record, agentProbe: SAME_PROCESS })).resolves.toMatchObject({
      refusal: 'chat_running'
    })
    await expect(judge({ record })).resolves.toMatchObject({ refusal: 'chat_unverifiable' })
    await expect(judge({ record, agentProbe: GONE })).resolves.toEqual({
      paused: true,
      proven: true
    })
  })
})
