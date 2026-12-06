import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionChoice
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { createClaudeCodeProcessSpawn } from '../../../../claude/child-process/claude-agent-sdk-process-spawn'
import { openKeptClaudeAgentConnection } from '../../../../claude/relay/claude-kept-agent-connection'
import type { ProviderChild } from '../../../../provider-process/provider-child'
import { providerRelayRunLiveness } from '../../../../provider-relay/app-provider-relays'
import { openTestDaemonOwnershipJournal } from '../../../../provider-relay/daemon-ownership-journal.test-fixture'
import {
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent
} from '../../../../provider-relay/provider-relay-ended-unproven-run.test-fixture'
import { setProviderRelayRunPlacement } from '../../../../provider-relay/provider-relay-run-placements'
import { createStructuredAgentSessionOwnerProbe } from '../../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const switchGate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => switchGate.released })
)

const CLAUDE = '/usr/bin/claude'

let rig: QueuedMessageTestRig | undefined
let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>> | undefined

async function cleanup(): Promise<void> {
  await rig?.dispose()
  rig = undefined
  await cleanupEndedUnprovenRuns()
  await journal?.remove()
  journal = undefined
}

afterEach(cleanup)

/** What a start was given to launch with. */
type Launched = {
  permissionMode: AgentChatPermissionChoice | undefined
  options: Readonly<Record<string, string>> | undefined
}

/**
 * A Claude chat after Orca restarted. `recovered` (the default): its daemon lists the chat's last
 * agent as ended with the tree close unproven. Otherwise a cold start: the chat has no relayed run.
 * From here the host's start is Claude's own: its opener looks for a kept agent, then its spawn
 * hook starts one under the daemon, and a dispatch writes to that agent's input.
 */
async function restartedChat(
  options: { recovered?: boolean; permissionMode?: AgentChatPermissionChoice } = {}
) {
  const recovered = options.recovered !== false
  journal = await openTestDaemonOwnershipJournal()
  await journal.publish()
  const agent = goneAgent()
  const run = await endedUnprovenRun('host-send', agent, recovered ? SESSION : 'another-chat')
  if (recovered) {
    const { relayId, daemon } = run.placement
    // What the first start's relayed launch left for the host to record with the run.
    setProviderRelayRunPlacement(SESSION, { kind: 'relayed', relayId, daemon })
  }
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    agentProcess: agent,
    probeOwner: createStructuredAgentSessionOwnerProbe(LOCAL_EXECUTION_HOST_ID),
    hostDeps: { isProviderSwitchReleased: () => switchGate.released }
  })
  rig = current
  if (recovered) {
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).toMatchObject({
      kind: 'relayed',
      relayId: run.relayId
    })
  }
  if (options.permissionMode) {
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      permissionMode: options.permissionMode,
      now: 1_700_000_000_000
    })
  }
  await current.crashRestartHostFromDisk()

  const children: ProviderChild[] = []
  /** `onNext`: runs once, as the next start begins and before it asks about the old run. */
  const attempts: { count: number; onNext?: () => void } = { count: 0 }
  const launched: Launched[] = []
  const scripted = current.adapter.acquire
  current.adapter.acquire = async (input) => {
    attempts.count += 1
    attempts.onNext?.()
    attempts.onNext = undefined
    const kept = await openKeptClaudeAgentConnection(SESSION, {
      pathToClaudeCodeExecutable: CLAUDE,
      cwd: run.dir,
      options: {}
    })
    if (kept) {
      throw new Error('the ended agent was reattached')
    }
    const spawner = createClaudeCodeProcessSpawn(undefined, process.platform, {
      pathToClaudeCodeExecutable: CLAUDE,
      relayChatKey: SESSION
    })
    const child = spawner.spawn({
      command: CLAUDE,
      args: ['--output-format', 'stream-json'],
      cwd: run.dir,
      env: {},
      signal: new AbortController().signal
    })
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    await spawner.bound
    children.push(child)
    launched.push({ permissionMode: input.permissionMode, options: input.options })
    return scripted(input)
  }
  current.dispatch.mockImplementation(async ({ body }) => {
    const line = `${JSON.stringify({ type: 'user', message: body })}\n`
    await new Promise<void>((resolve, reject) => {
      children.at(-1)!.stdin.write(line, (error) => (error ? reject(error) : resolve()))
    })
    return { state: 'admitted' as const }
  })
  /** What each agent the daemon started was given so far, oldest first. */
  const taken = new Map<object, string>()
  const given = (): string[] =>
    run.inputs.map((input) => {
      const all = (taken.get(input) ?? '') + String(input.read() ?? '')
      taken.set(input, all)
      return all
    })
  /** Sends, and waits until the host handed the message to an agent. */
  const sendAccepted = async (text: string): Promise<void> => {
    const { id, result } = current.send(text)
    await result
    await eventually(async () => {
      expect((await current.submission(id))?.handedOverAt).toBeDefined()
    })
    expect((await current.submission(id))?.rejection).toBeUndefined()
  }
  const spawns = (): number => run.calls.filter((call) => call === 'relaySpawn').length
  /** Waits until a start was tried for the chat since `tried` and none is still under way. */
  const startSettled = (tried: number): Promise<void> =>
    eventually(() => {
      expect(attempts.count).toBeGreaterThan(tried)
      const { runtimeState } = current.host.collaboratorsForTests()
      expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false)
    })
  /** Sends, and waits until the start it asked for was refused: the message reached no agent. */
  const sendRefused = async (text: string): Promise<void> => {
    const tried = attempts.count
    const { id, result } = current.send(text)
    await result
    await startSettled(tried)
    expect((await current.submission(id))?.handedOverAt).toBeUndefined()
  }
  return {
    current,
    run,
    given,
    attempts,
    launched,
    sendAccepted,
    sendRefused,
    startSettled,
    spawns
  }
}

const times = (text: string, part: string): number => text.split(part).length - 1

const itUnix = process.platform === 'win32' ? it.skip : it

itUnix(
  "a send after a restart reaches a new agent once the ended one's group is proven gone",
  async () => {
    const { current, run, given, sendAccepted, spawns } = await restartedChat()
    run.calls.length = 0

    await sendAccepted('after the restart')

    // The daemon started one agent for the chat, and the message went to it alone.
    expect(spawns()).toBe(1)
    const [ended, started] = given()
    expect(ended).toBe('')
    expect(times(started, 'after the restart')).toBe(1)
    // The chat's record now names the new run.
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).not.toMatchObject({
      relayId: run.relayId
    })
  }
)

itUnix(
  'a send is refused while the daemon start is not the one the run recorded, and a retry goes through once it is',
  async () => {
    const { run, given, sendAccepted, sendRefused, spawns } = await restartedChat()
    const { daemon } = run.placement
    run.calls.length = 0

    // The client speaks for another start of the daemon: nothing proves how that one launches.
    run.setStartedAtMs(1)
    await sendRefused('first try')
    expect(spawns()).toBe(0)
    expect(given()).toEqual([''])

    run.setStartedAtMs(daemon.startedAtMs)
    await sendAccepted('second try')
    expect(spawns()).toBe(1)
    expect(given()[0]).toBe('')
    expect(times(given()[1], 'second try')).toBe(1)
  },
  30_000
)

// The proof decides only whether the old run is over: what the next agent may do is the chat's
// own setting, as on any start.
itUnix.each(AGENT_CHAT_PERMISSION_MODES)(
  'a recovered start under %s launches with what a cold start launches with',
  async (permissionMode) => {
    const cold = await restartedChat({ recovered: false, permissionMode })
    await cold.sendAccepted('cold start')
    const coldLaunch = cold.launched.at(-1)
    const coldTurn = cold.current.dispatch.mock.calls.at(-1)![0].executionOptions
    expect(coldLaunch?.permissionMode).toBe(permissionMode)
    await cleanup()

    const recovered = await restartedChat({ permissionMode })
    await recovered.sendAccepted('recovered start')
    expect(recovered.launched.at(-1)).toEqual(coldLaunch)
    expect(recovered.current.dispatch.mock.calls.at(-1)![0].executionOptions).toEqual(coldTurn)
    expect(recovered.spawns()).toBe(1)
  },
  30_000
)

itUnix(
  'a send the app refuses starts nothing, recovered or not',
  async () => {
    for (const recovered of [false, true]) {
      const chat = await restartedChat({ recovered, permissionMode: 'ask' })
      chat.run.calls.length = 0
      // A pick that would drop the approvals the chat asks for is refused before any start.
      const sent = chat.current.send('On Pi', undefined, { targetSelection: { agent: 'pi' } })
      expect(await sent.result).toMatchObject({
        ok: false,
        refusal: { details: { reason: 'pickDropsApprovals' } }
      })
      await chat.current.host.flushAllStreamedEvents()
      expect(chat.attempts.count).toBe(0)
      expect(chat.spawns()).toBe(0)
      expect(chat.current.dispatch.mock.calls).toHaveLength(0)
      expect(chat.given().join('')).toBe('')
      await cleanup()
    }
  },
  30_000
)

// A background ask about the same run (the reconciler's, or the one at open) can overlap a send.
itUnix(
  'a background ask still reading the old run when a send starts the new one changes nothing',
  async () => {
    const { current, run, given, sendAccepted, spawns } = await restartedChat()
    const old = current.store.getRecord(SESSION)!
    run.calls.length = 0

    // The host's own read of the chat at launch is done, so the next listing is the background ask's.
    await current.restartOffers()
    // The daemon answers the background ask's listing of the chat only after the send's agent started.
    const held = run.holdNextChatListOf(SESSION)
    const background = providerRelayRunLiveness(old, { fresh: true, restart: true, waitMs: 30_000 })
    await held.reached
    await sendAccepted('while it reads')
    const placed = current.store.getRecord(SESSION)?.lastRunPlacement
    held.answer()

    // Its answer is about a run the chat no longer has: it grants no start and touches nothing.
    await expect(background).resolves.toBe('unknown')
    expect(spawns()).toBe(1)
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).toEqual(placed)
    const [ended, started] = given()
    expect(ended).toBe('')
    expect(times(started, 'while it reads')).toBe(1)
  },
  30_000
)

itUnix(
  'a send whose ask a background answer overtook is refused once, and the retry reaches one new agent',
  async () => {
    const { current, run, given, attempts, sendAccepted, startSettled, spawns } =
      await restartedChat()
    const old = current.store.getRecord(SESSION)!
    run.calls.length = 0

    // The daemon answers the start's own listing of the chat only after a background ask ended the run.
    let held: ReturnType<typeof run.holdNextChatListOf> | undefined
    const armed = new Promise<void>((resolve) => {
      attempts.onNext = () => {
        held = run.holdNextChatListOf(SESSION)
        resolve()
      }
    })
    const overtaken = current.send('first try')
    await overtaken.result
    await armed
    await held!.reached
    await expect(providerRelayRunLiveness(old, { fresh: true, restart: true })).resolves.toBe(
      'gone'
    )
    held!.answer()
    await startSettled(0)
    expect((await current.submission(overtaken.id))?.handedOverAt).toBeUndefined()
    expect(spawns()).toBe(0)
    expect(given()).toEqual([''])

    await sendAccepted('second try')
    expect(spawns()).toBe(1)
    const [ended, started] = given()
    expect(ended).toBe('')
    expect(times(started, 'second try')).toBe(1)
    expect(times(started, 'first try')).toBeLessThanOrEqual(1)
  },
  30_000
)

// The daemon can register an agent after its spawn's reply was lost. The app's own hold for an
// unanswered spawn ends with time; what the daemon lists for the chat still decides after it.
itUnix(
  'a send whose spawn reply was lost starts no second agent while the one it registered may run',
  async () => {
    const {
      current,
      run,
      given,
      sendAccepted,
      sendRefused: refusedSend,
      spawns
    } = await restartedChat()
    run.calls.length = 0

    run.loseNextSpawnReply()
    await refusedSend('first try')
    await eventually(() => expect(spawns()).toBe(1))
    const late = run.host.list(undefined, [SESSION]).relays.find((info) => info.exit === null)!
    expect(late.attached).toBe(false)

    // Within the app's hold for an unanswered spawn.
    await refusedSend('second try')
    expect(spawns()).toBe(1)

    // Past that hold the late agent is still listed live: nothing starts beside it.
    const realNow = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3 * 60_000)
    try {
      await refusedSend('third try')
      expect(spawns()).toBe(1)

      // Nor after the app restarted: the chat's record still names the ended run, so its daemon is
      // asked again.
      await current.crashRestartHostFromDisk()
      await refusedSend('fourth try')
      expect(spawns()).toBe(1)
      expect(given().join('')).toBe('')
      expect(
        run.host.list(undefined, [SESSION]).relays.find((info) => info.exit === null)
      ).toBeDefined()

      // It ended, its close as unprovable as the first one's, with no process left under its pid or
      // in its group.
      await expect(run.host.close(late.relayId, undefined)).resolves.toBe(false)
      await sendAccepted('fifth try')
      expect(spawns()).toBe(2)
      const [ended, untaken, started] = given()
      expect(ended + untaken).toBe('')
      expect(times(started, 'fifth try')).toBe(1)
    } finally {
      clock.mockRestore()
    }
  },
  60_000
)
