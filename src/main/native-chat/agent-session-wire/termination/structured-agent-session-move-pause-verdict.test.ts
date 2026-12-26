import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { relaunchedChat } from '../host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import * as runtimeAttribution from '../../../runtime/agent-session/records/agent-session-runtime-attribution'
import { readStructuredAgentSessionScheduledContinues } from './structured-agent-session-move-chat-work'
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
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

/** The app crashes and starts again as another run, which opens the same store. */
async function nextAppRun(current: QueuedMessageTestRig, run: string): Promise<void> {
  vi.spyOn(runtimeAttribution, 'agentSessionRuntimeIncarnation').mockReturnValue(run)
  await current.crashRestartHostFromDisk()
}

/** This app run gives up the crashed chat's claim without proof. */
async function giveUpClaim(current: QueuedMessageTestRig): Promise<void> {
  probe = PID_ONLY
  await current.store.reconcileOnRestart({ probe: async () => probe, now: NOW })
  await current.host.collaboratorsForTests().runtimeState.resolveRecovery(SESSION)
}

/** A chat whose app crashed mid-turn, as the next app run loads it. */
async function crashedChat(hasOpenDispatch = () => false): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    restartable: true,
    probeOwner: async () => probe,
    hostDeps: { hasOpenDispatch }
  })
  await rig.workingSend()
  await nextAppRun(rig, 'run-2')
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
    await giveUpClaim(current)
    await expect(sleep(current, true)).resolves.toEqual(refused('chat_released_this_run'))

    await nextAppRun(current, 'run-3')
    const { workspaceId } = current.store.getConversation(SESSION)!.location
    await current.host.conversation(SESSION)
    await expect(current.host.sleepWorkspace.moveBlockingChats([workspaceId])).resolves.toEqual([])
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
    await giveUpClaim(current)
    await nextAppRun(current, 'run-3')
    unfinished = true
    await expect(sleep(current, true)).resolves.toEqual(refused('chat_unverifiable'))
  })
})

it('holds an automatic move for a chat Orca continues once its usage limit resets', async () => {
  const { current, host, rest, setEnabled } = await relaunchedChat()
  const { workspaceId } = current.store.getConversation(SESSION)!.location
  await rest()
  const scheduled = () => readStructuredAgentSessionScheduledContinues(host, [workspaceId])
  await expect(host.sleepWorkspace.moveBlockingChats([workspaceId])).resolves.toEqual([])
  await expect(scheduled()).resolves.toMatchObject([{ sessionId: SESSION, state: 'working' }])
  setEnabled(false)
  await expect(scheduled()).resolves.toEqual([])
  setEnabled(true)
  vi.spyOn(host.usageLimitContinue, 'readCleanupUsageLimitWait').mockRejectedValue(new Error('x'))
  await expect(scheduled()).resolves.toMatchObject([{ state: 'unverifiable' }])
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
      child?: boolean
      lease?: Partial<AgentSessionRecord['lease']>
      claimProbe?: AgentSessionOwnerProbe
      /** Judged in the run that gave the claim up. */
      sameRun?: boolean
      agentProbe?: AgentSessionOwnerProbe
    } = {}
  ) {
    probe = PID_ONLY
    const current = await crashedChat()
    await giveUpClaim(current)
    if (!over.sameRun) {
      await nextAppRun(current, 'run-3')
    }
    const stored = current.store.getRecord(SESSION)!
    const record = { ...stored, ...over.record, lease: { ...stored.lease, ...over.lease } }
    const { sessions } = current.host.collaboratorsForTests()
    if (over.child) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a child's presence is read.
      vi.spyOn(sessions, 'get').mockReturnValue({ child: {} } as ReturnType<typeof sessions.get>)
    }
    return judgeStructuredAgentSessionMovePause(
      {
        store: {
          getRecord: () => (over.record === null ? null : record),
          replacedRuntime: current.store.replacedRuntime
        },
        adapter: { hasOwnedAcquisition: () => over.owned === true },
        sessions,
        starting: () => over.starting === true,
        probeRecord: async ({ lease }) =>
          lease.ownerProcess?.pid === agent.pid
            ? (over.agentProbe ?? PID_ONLY)
            : (over.claimProbe ?? PID_ONLY)
      },
      SESSION
    )
  }

  it('refuses one this build cannot read, or that runs or starts here', async () => {
    await expect(judge({ record: null })).resolves.toEqual({
      paused: false,
      refusal: 'chat_unreadable'
    })
    await expect(judge({ child: true })).resolves.toMatchObject({ refusal: 'chat_running' })
    await expect(judge({ starting: true })).resolves.toMatchObject({ refusal: 'chat_running' })
    await expect(judge({ owned: true })).resolves.toMatchObject({ refusal: 'chat_running' })
  })

  it('needs proof for an agent the terminal host may have kept running', async () => {
    const record = { lastRunPlacement: relayed }
    await expect(judge({ record, agentProbe: SAME_PROCESS })).resolves.toMatchObject({
      refusal: 'chat_running'
    })
    await expect(judge({ record })).resolves.toMatchObject({ refusal: 'chat_unverifiable' })
  })

  it('takes a gone terminal-host agent as proof only for the claim it ran under', async () => {
    const run = (fence: number) => ({ lastRunPlacement: { ...relayed, fence } })
    const released = { lease: { runtimeFence: 5 }, agentProbe: GONE }
    // Given up in this run, so only proof can pause it.
    await expect(judge({ ...released, record: run(4), sameRun: true })).resolves.toEqual({
      paused: true,
      proven: true
    })
    await expect(judge({ ...released, record: run(3), sameRun: true })).resolves.toEqual({
      paused: false,
      refusal: 'chat_released_this_run'
    })
    // A later start's claim, still held, needs its own proof.
    const held = {
      record: run(4),
      agentProbe: GONE,
      lease: { runtimeFence: 5, claimStatus: 'reserved' as const, reservedSpawnToken: 'later' }
    }
    await expect(judge(held)).resolves.toMatchObject({ refusal: 'chat_unverifiable' })
    await expect(
      judge({ ...held, claimProbe: { outcome: 'reservation-unused' } })
    ).resolves.toEqual({ paused: true, proven: true })
  })

  it('needs proof for a claim still held with no process recorded', async () => {
    const lease = { claimStatus: 'reserved' as const, reservedSpawnToken: 'token' }
    await expect(judge({ lease })).resolves.toMatchObject({ refusal: 'chat_unverifiable' })
  })
})
