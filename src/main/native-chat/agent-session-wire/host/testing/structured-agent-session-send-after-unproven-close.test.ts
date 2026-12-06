import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionChoice
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { ClaudeStreamJsonConnection } from '../../../../claude/claude-stream-json-connection'
import { claudeChatConnectionOpener } from '../../../../claude/relay/claude-kept-agent-connection'
import { claudeStructuredPermissionOptions } from '../../../../claude/structured/launch/claude-structured-permission-options'
import { PROTOCOL_VERSION } from '../../../../daemon/protocol/daemon-protocol-version'
import { providerRelayRunLiveness } from '../../../../provider-relay/app-provider-relays'
import { openTestDaemonOwnershipJournal } from '../../../../provider-relay/daemon-ownership-journal.test-fixture'
import {
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent
} from '../../../../provider-relay/provider-relay-ended-unproven-run.test-fixture'
import {
  createTestHost,
  routeTestRelayClients
} from '../../../../provider-relay/provider-relay-host.test-fixture'
import { setProviderRelayRunPlacement } from '../../../../provider-relay/provider-relay-run-placements'
import { createStructuredAgentSessionOwnerProbe } from '../../../../runtime/agent-session/ownership/structured-agent-session-owner-probe'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  type RigSendOptions
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

const switchGate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => switchGate.released })
)

const CLAUDE = '/usr/bin/claude'

let rig: QueuedMessageTestRig | undefined
let journal: Awaited<ReturnType<typeof openTestDaemonOwnershipJournal>> | undefined
let opened: ClaudeStreamJsonConnection[] = []

async function cleanup(): Promise<void> {
  await Promise.all(opened.splice(0).map((connection) => connection.close().catch(() => false)))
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
 * `updated`: the app was updated since, so that daemon speaks the protocol before this build's and
 * new agents start under this build's own daemon (`current`), which lists nothing for the chat.
 * From here the host's start is Claude's own: its opener looks for a kept agent, then its spawn
 * hook starts one under the daemon, and a dispatch writes to that agent's input.
 */
async function restartedChat(
  options: {
    recovered?: boolean
    updated?: boolean
    permissionMode?: AgentChatPermissionChoice
  } = {}
) {
  const recovered = options.recovered !== false
  journal = await openTestDaemonOwnershipJournal()
  await journal.publish()
  const agent = goneAgent()
  const run = await endedUnprovenRun(
    'host-send',
    agent,
    recovered ? SESSION : 'another-chat',
    undefined,
    options.updated ? PROTOCOL_VERSION - 1 : undefined
  )
  const daemon = options.updated
    ? await createTestHost({
        prefix: 'orca-relay-current-',
        instance: `daemon-start-current-${randomUUID()}`,
        agentPid: goneAgent().pid,
        onCreated: (stdout, stdin) => {
          run.inputs.push(stdin)
          run.outputs.push(stdout)
        }
      })
    : run
  if (daemon !== run) {
    routeTestRelayClients(daemon.client, [run.client])
  }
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

  const connections: ClaudeStreamJsonConnection[] = []
  opened = connections
  /** `onNext`: runs once, as the next start begins and before it asks about the old run. */
  const attempts: { count: number; onNext?: () => void } = { count: 0 }
  const launched: Launched[] = []
  const open = claudeChatConnectionOpener(SESSION)
  const scripted = current.adapter.acquire
  current.adapter.acquire = async (input) => {
    attempts.count += 1
    attempts.onNext?.()
    attempts.onNext = undefined
    // Claude's own start, as its adapter makes it: the chat's permission pick becomes the launch's
    // options, the opener looks for a kept agent, and the Agent SDK's launch goes to the daemon.
    connections.push(
      await open(
        {
          pathToClaudeCodeExecutable: CLAUDE,
          cwd: run.dir,
          options: claudeStructuredPermissionOptions(input.permissionMode ?? 'ask')
        },
        {}
      )
    )
    attendAgents()
    launched.push({ permissionMode: input.permissionMode, options: input.options })
    return scripted(input)
  }
  current.dispatch.mockImplementation(async ({ body, executionOptions }) => {
    const connection = connections.at(-1)!
    // The turn's read-only mode goes to the agent by the connection call Claude's adapter makes.
    if (executionOptions?.interactionMode === 'plan') {
      await connection.setPermissionMode('plan', { timeoutMs: 10_000 })
    }
    await connection.send({ type: 'user', message: body })
    return { state: 'admitted' as const }
  })
  /** What each agent the daemon started was given so far, oldest first. */
  const taken = new Map<object, string>()
  const givenTo = (index: number): string => {
    const input = run.inputs[index]
    const all = (taken.get(input) ?? '') + String(input.read() ?? '')
    taken.set(input, all)
    return all
  }
  const given = (): string[] => run.inputs.map((_input, index) => givenTo(index))
  /**
   * Stands in for the Claude CLI behind each agent the daemon started: it answers every control
   * request (the SDK's `initialize`, a mode change) with success, and does nothing else.
   */
  const answered = new Set<string>()
  const attended = new WeakSet<object>()
  const attendAgents = (): void => {
    for (const [index, input] of run.inputs.entries()) {
      if (attended.has(input)) {
        continue
      }
      attended.add(input)
      const answer = (): void => {
        for (const line of givenTo(index).split('\n').slice(0, -1)) {
          const asked: { type?: string; request_id?: string } = JSON.parse(line)
          if (
            asked.type === 'control_request' &&
            asked.request_id &&
            !answered.has(asked.request_id)
          ) {
            answered.add(asked.request_id)
            const response = { subtype: 'success', request_id: asked.request_id, response: {} }
            run.outputs[index].write(`${JSON.stringify({ type: 'control_response', response })}\n`)
          }
        }
      }
      input.on('readable', answer)
      answer()
    }
  }
  const handedOver = async (id: string): Promise<void> => {
    await eventually(async () => {
      expect((await current.submission(id))?.handedOverAt).toBeDefined()
    })
    expect((await current.submission(id))?.rejection).toBeUndefined()
  }
  /** Sends, and waits until the host handed the message to an agent. */
  const sendAccepted = async (text: string, options?: RigSendOptions): Promise<void> => {
    const { id, result } = current.send(text, undefined, options)
    await result
    await handedOver(id)
  }
  /** Agents this build's daemon was asked to start; an older daemon is never asked for one. */
  const spawns = (): number => {
    if (daemon !== run) {
      expect(run.calls).not.toContain('relaySpawn')
    }
    return daemon.calls.filter((call) => call === 'relaySpawn').length
  }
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
  /**
   * The chat's Retry: a refused message comes back to the chat as not sent, and its own send is
   * pressed again. Answers the new submission's id.
   */
  const retry = async (): Promise<string> => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    const returned = page.ok
      ? (page.page.queuedMessages ?? []).filter((message) => message.state === 'returned')
      : []
    expect(returned).toHaveLength(1)
    const sent = await current.sendNow(returned[0].messageId)
    if (!sent.ok) {
      throw new Error('the retry was not accepted')
    }
    return sent.value.clientMessageId
  }
  const retryAccepted = async (): Promise<void> => handedOver(await retry())
  const retryRefused = async (): Promise<void> => {
    const tried = attempts.count
    const id = await retry()
    await startSettled(tried)
    expect((await current.submission(id))?.handedOverAt).toBeUndefined()
  }
  return {
    current,
    run,
    daemon,
    given,
    attempts,
    launched,
    sendAccepted,
    sendRefused,
    retryAccepted,
    retryRefused,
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
  'a send is refused while the daemon start is not the one the run recorded, and its Retry goes through once it is',
  async () => {
    const { run, given, sendRefused, retryRefused, retryAccepted, spawns } = await restartedChat()
    const { daemon } = run.placement
    run.calls.length = 0

    // The client speaks for another start of the daemon: nothing proves how that one launches.
    run.setStartedAtMs(1)
    await sendRefused('the message')
    await retryRefused()
    expect(spawns()).toBe(0)
    expect(given()).toEqual([''])

    run.setStartedAtMs(daemon.startedAtMs)
    await retryAccepted()
    expect(spawns()).toBe(1)
    expect(given()[0]).toBe('')
    expect(times(given()[1], 'the message')).toBe(1)
  },
  30_000
)

/** The flag Claude's CLI is launched with for each pick: what the agent may do without asking. */
const CLAUDE_FLAG: Record<(typeof AGENT_CHAT_PERMISSION_MODES)[number], string> = {
  ask: '--permission-mode=default',
  'accept-edits': '--permission-mode=acceptEdits',
  auto: '--permission-mode=auto',
  'full-access': '--dangerously-skip-permissions'
}
const grantsOf = (commandLine: string[] | undefined): string[] =>
  (commandLine ?? []).filter((arg) => /permission/.test(arg))

// The proof decides only whether the old run is over: what the next agent may do is the chat's
// own setting, as on any start. Checked on the command line the daemon is asked to run, which the
// Agent SDK built from the launch's options.
itUnix.each(AGENT_CHAT_PERMISSION_MODES)(
  'a recovered start under %s asks the daemon for the agent a cold start asks for',
  async (permissionMode) => {
    const cold = await restartedChat({ recovered: false, permissionMode })
    await cold.sendAccepted('cold start')
    const coldLaunch = cold.launched.at(-1)
    const coldCommand = cold.run.spawnCommands.at(-1)
    const coldTurn = cold.current.dispatch.mock.calls.at(-1)![0].executionOptions
    expect(coldLaunch?.permissionMode).toBe(permissionMode)
    // Exactly this pick's grant, and no other.
    expect(grantsOf(coldCommand)).toEqual([CLAUDE_FLAG[permissionMode]])
    expect(times(cold.given().at(-1)!, 'cold start')).toBe(1)
    await cleanup()

    const recovered = await restartedChat({ permissionMode })
    await recovered.sendAccepted('recovered start')
    expect(recovered.spawns()).toBe(1)
    expect(recovered.launched.at(-1)).toEqual(coldLaunch)
    expect(recovered.run.spawnCommands.at(-1)).toEqual(coldCommand)
    expect(recovered.current.dispatch.mock.calls.at(-1)![0].executionOptions).toEqual(coldTurn)
    const [ended, started] = recovered.given()
    expect(ended).toBe('')
    expect(times(started, 'recovered start')).toBe(1)
  },
  30_000
)

// Claude has no read-only pick for a start: read-only is plan mode, which each turn carries and
// the agent is told before the turn's message.
itUnix(
  'a recovered start whose first message is in plan mode tells the new agent so before the message',
  async () => {
    const plan = { carried: { interactionMode: 'plan' }, optionsAgent: 'claude' as const }
    const cold = await restartedChat({ recovered: false, permissionMode: 'ask' })
    await cold.sendAccepted('cold start', plan)
    const coldTurn = cold.current.dispatch.mock.calls.at(-1)![0].executionOptions
    expect(coldTurn).toMatchObject({ interactionMode: 'plan' })
    const coldCommand = cold.run.spawnCommands.at(-1)
    await cleanup()

    const recovered = await restartedChat({ permissionMode: 'ask' })
    await recovered.sendAccepted('recovered start', plan)
    expect(recovered.spawns()).toBe(1)
    expect(recovered.run.spawnCommands.at(-1)).toEqual(coldCommand)
    expect(recovered.current.dispatch.mock.calls.at(-1)![0].executionOptions).toEqual(coldTurn)
    const [ended, started] = recovered.given()
    expect(ended).toBe('')
    const lines = started.split('\n')
    const told = lines.findIndex((line) => /"set_permission_mode".*"plan"/.test(line))
    const message = lines.findIndex((line) => line.includes('recovered start'))
    expect(told).toBeGreaterThanOrEqual(0)
    expect(message).toBeGreaterThan(told)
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
  'a send whose ask a background answer overtook is refused once, and its Retry reaches one new agent',
  async () => {
    const { current, run, given, attempts, retryAccepted, startSettled, spawns } =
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

    await retryAccepted()
    expect(spawns()).toBe(1)
    const [ended, started] = given()
    expect(ended).toBe('')
    expect(times(started, 'first try')).toBe(1)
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

// After an app update the ended run's daemon is an older one, and the next agent starts under this
// build's daemon. The older daemon's listing says nothing about what the newer one runs.
itUnix(
  'after an update, a Retry starts no second agent beside one the current daemon registered late',
  async () => {
    const { current, run, daemon, given, sendRefused, retryRefused, retryAccepted, spawns } =
      await restartedChat({ updated: true })
    daemon.calls.length = 0

    // The older daemon's run is proven over, so the start goes to the current daemon, whose reply
    // is lost; that daemon registers the agent only afterwards.
    daemon.loseNextSpawnReply(true)
    await sendRefused('the message')
    expect(spawns()).toBe(1)
    await daemon.registerLostSpawn()
    const late = daemon.host.list(undefined, [SESSION]).relays.find((info) => info.exit === null)!
    expect(late.attached).toBe(false)

    // The app's own hold for the unanswered spawn is over and the app restarted: the chat's record
    // still names the older daemon's run, which that daemon alone can't speak for any more.
    const realNow = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3 * 60_000)
    try {
      await current.crashRestartHostFromDisk()
      await retryRefused()
      expect(spawns()).toBe(1)
      expect(given().join('')).toBe('')
      expect(current.store.getRecord(SESSION)?.lastRunPlacement).toMatchObject({
        relayId: run.relayId
      })

      // The late agent ended: the Retry starts the chat's one new agent under the current daemon.
      await daemon.host.close(late.relayId, undefined)
      await retryAccepted()
      expect(spawns()).toBe(2)
      const [ended, untaken, started] = given()
      expect(ended + untaken).toBe('')
      expect(times(started, 'the message')).toBe(1)
    } finally {
      clock.mockRestore()
    }
  },
  60_000
)

// The same update with nothing lost: the older daemon's proof and the current daemon's empty
// listing start the chat's next agent under the current daemon.
itUnix(
  'after an update, a send reaches a new agent under the current daemon',
  async () => {
    const { current, run, daemon, given, sendAccepted, spawns } = await restartedChat({
      updated: true
    })
    daemon.calls.length = 0

    await sendAccepted('after the update')
    expect(spawns()).toBe(1)
    const [ended, started] = given()
    expect(ended).toBe('')
    expect(times(started, 'after the update')).toBe(1)
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).toMatchObject({
      daemon: { instance: daemon.client.getDaemonIdentity()?.launchNonce }
    })
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).not.toMatchObject({
      relayId: run.relayId
    })
  },
  30_000
)
