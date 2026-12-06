import { afterEach, expect, it, vi } from 'vitest'
import {
  AGENT_CHAT_PERMISSION_MODES,
  type AgentChatPermissionChoice
} from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  type ClaudeStreamJsonConnection,
  openClaudeStreamJsonConnection
} from '../../../../claude/claude-stream-json-connection'
import { claudeChatConnectionOpener } from '../../../../claude/relay/claude-kept-agent-connection'
import { claudeBotSessionOptions } from '../../../../claude/structured/launch/claude-bot-session-options'
import { claudeStructuredPermissionOptions } from '../../../../claude/structured/launch/claude-structured-permission-options'
import { claudeLaunchPermissions } from '../../../../claude/structured/permissions/claude-structured-inbound-control'
import { ClaudePromptRegistry } from '../../../../claude/structured/permissions/claude-prompt-registry'
import { SessionMcpTools } from '../../../../mcp-servers/session-mcp-tools'
import { providerRelayRunLiveness } from '../../../../provider-relay/app-provider-relays'
import { openTestDaemonOwnershipJournal } from '../../../../provider-relay/daemon-ownership-journal.test-fixture'
import {
  cleanupEndedUnprovenRuns,
  endedUnprovenRun,
  goneAgent
} from '../../../../provider-relay/provider-relay-ended-unproven-run.test-fixture'
import { installProviderRelayRecords } from '../../../../provider-relay/provider-relay-placed-records'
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

/** How a start is made outside the daemon: Claude's opener is told its tools or session end with this app. */
type AppBound = NonNullable<Parameters<typeof claudeChatConnectionOpener>[2]>

/**
 * A Claude chat after Orca restarted. `recovered` (the default): its daemon lists the chat's last
 * agent as ended with the tree close unproven. Otherwise a cold start: the chat has no relayed run.
 * `readOnly`: a look-around run, held to Orca's read-only limits as launch resolution adds them.
 * `appBound`: the start runs in this app (`direct`), not under the daemon.
 * From here the host's start is Claude's own: its opener looks for a kept agent, then its spawn
 * hook starts one under the daemon, and a dispatch writes to that agent's input.
 */
async function restartedChat(
  options: {
    recovered?: boolean
    permissionMode?: AgentChatPermissionChoice
    readOnly?: true
    appBound?: AppBound
  } = {}
) {
  const recovered = options.recovered !== false
  journal = await openTestDaemonOwnershipJournal()
  await journal.publish()
  const agent = goneAgent()
  const run = await endedUnprovenRun('host-send', agent, recovered ? SESSION : 'another-chat')
  if (recovered) {
    // What the first start's relayed launch left for the host to record with the run.
    setProviderRelayRunPlacement(SESSION, {
      kind: 'relayed',
      relayId: run.relayId,
      daemon: run.placement.daemon
    })
  }
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    agentProcess: agent,
    probeOwner: createStructuredAgentSessionOwnerProbe(LOCAL_EXECUTION_HOST_ID),
    hostDeps: { isProviderSwitchReleased: () => switchGate.released }
  })
  rig = current
  // The relay reads and marks the chat's record in the session host's own store.
  installProviderRelayRecords({
    get: (sessionId) => current.store.getRecord(sessionId),
    list: () => [],
    markRestartByProof: (sessionId, relayId) =>
      current.store.updateRecord(sessionId, { kind: 'restart-by-proof', relayId })
  })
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
  /**
   * `onNext`: runs once, as the next start begins and before it asks about the old run.
   * `betweenAsks`: runs once, after the opener asked for a kept agent and found none, and before
   * the Agent SDK's spawn asks again on its own.
   */
  const attempts: { count: number; onNext?: () => void; betweenAsks?: () => Promise<void> } = {
    count: 0
  }
  const launched: Launched[] = []
  /** A launch in this app, outside the daemon. None of these chats may make one. */
  const direct = vi.fn<typeof openClaudeStreamJsonConnection>(async () => {
    throw new Error('launched in the app')
  })
  const open = options.appBound
    ? claudeChatConnectionOpener(SESSION, direct, options.appBound)
    : claudeChatConnectionOpener(SESSION, async (launch, handlers) => {
        const between = attempts.betweenAsks
        attempts.betweenAsks = undefined
        await between?.()
        return openClaudeStreamJsonConnection(launch, handlers)
      })
  // A look-around run's limits, from the launch resolution's own source for them.
  const readOnly = options.readOnly
    ? await claudeBotSessionOptions(
        { instructions: async () => null, readOnly: 'look-around' },
        [],
        SessionMcpTools.none,
        { mcpConfig: false }
      )
    : {}
  const scripted = current.adapter.acquire
  current.adapter.acquire = async (input) => {
    attempts.count += 1
    attempts.onNext?.()
    attempts.onNext = undefined
    // Claude's own start, as its adapter makes it: the chat's permission pick and its run's limits
    // become the launch's options, the opener looks for a kept agent, and the Agent SDK's launch
    // goes to the daemon. Requests the agent sends back are answered by the launch's own handlers.
    const sdkOptions = {
      ...claudeStructuredPermissionOptions(input.permissionMode ?? 'ask'),
      ...readOnly
    }
    const { handlers } = claudeLaunchPermissions(
      { sessionId: SESSION, prompts: new ClaudePromptRegistry(), emit: () => {} },
      {
        options: sdkOptions,
        providerSessionId: 'provider-session',
        readOnly: options.readOnly ? 'look-around' : null
      }
    )
    connections.push(
      await open(
        { pathToClaudeCodeExecutable: CLAUDE, cwd: run.dir, options: sdkOptions },
        options.readOnly ? handlers : {}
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
  /** The agent `index` asks the app, as the Claude CLI does; answers the app's reply to it. */
  const agentAsks = async (
    index: number,
    requestId: string,
    request: Record<string, unknown>
  ): Promise<Record<string, unknown>> => {
    run.outputs[index].write(
      `${JSON.stringify({ type: 'control_request', request_id: requestId, request })}\n`
    )
    let reply: Record<string, unknown> | undefined
    await eventually(() => {
      const replies = givenTo(index)
        .split('\n')
        .slice(0, -1)
        .map((line): { type?: string; response?: Record<string, unknown> } => JSON.parse(line))
        .filter((line) => line.type === 'control_response')
      reply = replies.find((line) => line.response?.request_id === requestId)?.response
      expect(reply).toBeDefined()
    })
    return reply!
  }
  /** The id the SDK gave the launch's first tool-call hook, as the agent learned it at start. */
  const toolCallHookOf = (index: number): string | undefined => {
    for (const line of givenTo(index).split('\n').slice(0, -1)) {
      const asked: {
        request?: { subtype?: string; hooks?: { PreToolUse?: { hookCallbackIds?: string[] }[] } }
      } = JSON.parse(line)
      if (asked.request?.subtype === 'initialize') {
        return asked.request.hooks?.PreToolUse?.[0]?.hookCallbackIds?.[0]
      }
    }
    return undefined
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
  /** Agents the daemon was asked to start. */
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
    given,
    direct,
    agentAsks,
    toolCallHookOf,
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

// Plan mode is a mode of a turn, not a pick for a start and not Orca's read-only policy (the
// look-around case below): each turn carries it, and the agent is told before the turn's message.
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

// The app can admit a start on proof and never learn what became of it: the spawn's reply is lost
// and the daemon registers the agent afterwards. Once the daemon drops the ended run, its word
// alone would let the next start through beside that agent. The chat's record keeps the admission.
itUnix(
  'a Retry starts no second agent beside one registered late, after the daemon dropped the ended run and the app restarted',
  async () => {
    const { current, run, given, sendRefused, retryRefused, retryAccepted, spawns } =
      await restartedChat()
    run.calls.length = 0

    run.loseNextSpawnReply(true)
    await sendRefused('the message')
    expect(spawns()).toBe(1)
    await run.registerLostSpawn()
    const late = run.host.list(undefined, [SESSION]).relays.find((info) => info.exit === null)!
    expect(late.attached).toBe(false)
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).toMatchObject({
      relayId: run.relayId,
      restartByProof: true
    })

    // A later close proved the ended run's tree closed: its daemon lists it no more.
    run.proveCloses()
    await run.host.close(run.relayId, undefined)
    expect(run.host.list([run.relayId]).relays).toEqual([])

    // The app's own hold for the unanswered spawn is over, and the app restarted.
    const realNow = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3 * 60_000)
    try {
      await current.crashRestartHostFromDisk()
      await retryRefused()
      expect(spawns()).toBe(1)
      expect(given().join('')).toBe('')
      expect(current.store.getRecord(SESSION)?.lastRunPlacement).toMatchObject({
        relayId: run.relayId,
        restartByProof: true
      })

      // The late agent is retired: its daemon lists nothing for the chat, and the Retry starts
      // the chat's one new agent.
      await run.host.close(late.relayId, undefined)
      expect(run.host.list(undefined, [SESSION]).relays).toEqual([])
      await retryAccepted()
      expect(spawns()).toBe(2)
      const [ended, untaken, started] = given()
      expect(ended + untaken).toBe('')
      expect(times(started, 'the message')).toBe(1)
      // The new run's record names that run, and carries no admission of its own.
      const placed = current.store.getRecord(SESSION)?.lastRunPlacement
      expect(placed).toMatchObject({ kind: 'relayed' })
      expect(placed).not.toMatchObject({ relayId: run.relayId })
      expect(placed).not.toHaveProperty('restartByProof')
    } finally {
      clock.mockRestore()
    }
  },
  60_000
)

// Claude's start asks twice: its opener for a kept agent, then the Agent SDK's spawn on its own.
// The daemon can drop the ended run between the two (the first ask retries its close), and the
// second ask then has only that daemon's word. The admission the first ask made on proof is on
// the chat's record by then, so the start is still held to what that daemon lists for the chat.
itUnix(
  'a Retry starts no second agent when the daemon dropped the ended run between the opener ask and the spawn ask',
  async () => {
    const { current, run, given, attempts, sendRefused, retryRefused, retryAccepted, spawns } =
      await restartedChat()
    run.calls.length = 0

    let listedBetween: unknown
    let markedBetween: unknown
    attempts.betweenAsks = async () => {
      markedBetween = current.store.getRecord(SESSION)?.lastRunPlacement
      // A close proves the ended run's tree closed after all: its daemon lists it no more.
      run.proveCloses()
      await run.host.close(run.relayId, undefined)
      listedBetween = run.host.list(undefined, [SESSION]).relays
    }
    run.loseNextSpawnReply(true)
    await sendRefused('the message')
    expect(listedBetween).toEqual([])
    expect(spawns()).toBe(1)
    await run.registerLostSpawn()
    const late = run.host.list(undefined, [SESSION]).relays.find((info) => info.exit === null)!
    expect(late.attached).toBe(false)

    // The app's own hold for the unanswered spawn is over, and the app restarted.
    const realNow = Date.now
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3 * 60_000)
    try {
      await current.crashRestartHostFromDisk()
      await retryRefused()
      expect(spawns()).toBe(1)
      expect(given().join('')).toBe('')
      expect(current.store.getRecord(SESSION)?.lastRunPlacement).toMatchObject({
        relayId: run.relayId,
        restartByProof: true
      })

      // The late agent is retired: the Retry starts the chat's one new agent.
      await run.host.close(late.relayId, undefined)
      expect(run.host.list(undefined, [SESSION]).relays).toEqual([])
      await retryAccepted()
      expect(spawns()).toBe(2)
      const [ended, untaken, started] = given()
      expect(ended + untaken).toBe('')
      expect(times(started, 'the message')).toBe(1)
      expect(current.store.getRecord(SESSION)?.lastRunPlacement).not.toHaveProperty(
        'restartByProof'
      )
      // The opener's ask had left the admission on the record before the spawn asked.
      expect(markedBetween).toMatchObject({ relayId: run.relayId, restartByProof: true })
    } finally {
      clock.mockRestore()
    }
  },
  60_000
)

// A start whose tools or session end with this app runs outside the daemon. No proof about a
// daemon's run admits it: the chat keeps the refusal it had, and nothing is launched in the app.
itUnix.each<[string, AppBound]>([
  ['its tools are bound to this app', { appBoundGrants: true }],
  ['its session is not saved (a reply-only run)', { options: { persistSession: false } }]
])(
  'a send and its Retry start nothing in the app when %s',
  async (_name, appBound) => {
    // The chat with no relayed run: its start is the app's own launch.
    const cold = await restartedChat({ recovered: false, appBound })
    await cold.sendRefused('cold start')
    expect(cold.direct).toHaveBeenCalled()
    await cleanup()

    const { current, run, direct, given, sendRefused, retryRefused, spawns } = await restartedChat({
      appBound
    })
    run.calls.length = 0
    await sendRefused('the message')
    await retryRefused()
    expect(direct).not.toHaveBeenCalled()
    expect(spawns()).toBe(0)
    expect(given()).toEqual([''])
    expect(current.store.getRecord(SESSION)?.lastRunPlacement).not.toHaveProperty('restartByProof')
  },
  30_000
)

// A look-around run is read-only by Orca's own limits, not by a pick or a turn's mode: tools the
// CLI is told not to offer, a hook that decides every tool call, and a refusal of every ask.
itUnix(
  'a recovered look-around start is held to the read-only limits a cold one is',
  async () => {
    type Chat = Awaited<ReturnType<typeof restartedChat>>
    /** What the new agent was started with, and what the app answers its tool calls and asks. */
    const heldTo = async (chat: Chat) => {
      const agent = chat.run.inputs.length - 1
      const hook = chat.toolCallHookOf(agent)
      expect(hook).toBeDefined()
      const toolCall = (id: string, name: string, input: Record<string, unknown>) =>
        chat.agentAsks(agent, id, {
          subtype: 'hook_callback',
          callback_id: hook,
          tool_use_id: id,
          input: { hook_event_name: 'PreToolUse', tool_name: name, tool_input: input }
        })
      return {
        command: chat.run.spawnCommands.at(-1),
        write: await toolCall('tool-write', 'Write', { file_path: '/tmp/note', content: 'x' }),
        remove: await toolCall('tool-remove', 'Bash', { command: 'rm -rf /tmp/note' }),
        read: await toolCall('tool-read', 'Read', { file_path: '/tmp/note' }),
        approval: await chat.agentAsks(agent, 'ask-approval', {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'git status' },
          tool_use_id: 'tool-approval'
        })
      }
    }

    const cold = await restartedChat({ recovered: false, readOnly: true })
    await cold.sendAccepted('cold start')
    const coldLimits = await heldTo(cold)
    const denied = { response: { hookSpecificOutput: { permissionDecision: 'deny' } } }
    expect(coldLimits.write).toMatchObject(denied)
    expect(coldLimits.remove).toMatchObject(denied)
    expect(coldLimits.read).toMatchObject({
      response: { hookSpecificOutput: { permissionDecision: 'allow' } }
    })
    expect(coldLimits.approval).toMatchObject({ response: { behavior: 'deny' } })
    expect(coldLimits.command?.join(' ')).toMatch(/disallowed\S*[ =]\S*Write/)
    await cleanup()

    const recovered = await restartedChat({ readOnly: true })
    await recovered.sendAccepted('recovered start')
    expect(recovered.spawns()).toBe(1)
    expect(await heldTo(recovered)).toEqual(coldLimits)
    const [ended, started] = recovered.given()
    expect(ended).toBe('')
    expect(times(started, 'recovered start')).toBe(1)
  },
  30_000
)
