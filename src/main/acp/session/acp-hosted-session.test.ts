import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  initializeActiveTeamProfile,
  observeActiveTeamSession
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { GAJAE_CODE_ACP_DIALECT } from '../../gajae-code/gajae-code-acp-dialect'
import { GAJAE_CODE_LAUNCH_SPEC } from '../../gajae-code/gajae-code-acp-launch-spec'
import type { AcpSessionHost } from '../acp-dialects/acp-hosted-session-dialect'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { createAcpAgentConnection, type AcpAgentConnection } from '../process/acp-agent-connection'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'
import { AcpStructuredChildren } from './children/acp-structured-child-lifecycle'
import { endExitedAcpRun } from './children/acp-hosted-session-exit'
import { AGENT } from './testing/acp-hosted-agent.test-fixture'

const disposals: (() => Promise<unknown>)[] = []
afterEach(async () => {
  setAgentFullAccessPolicy(() => false)
  for (const dispose of disposals.splice(0).toReversed()) {
    await dispose()
  }
})

type SessionHostHooks = {
  end: (host: AcpSessionHost | undefined) => Promise<void>
  read?: () => Promise<AcpSessionHost | undefined>
}

/** A chat on a real agent process whose session `end` ends once that process is gone. */
async function openChat(
  sessionHost: SessionHostHooks,
  chat: { goal?: 'goal' | 'refuses-first-pause' } = {}
) {
  const folder = await mkdtemp(join(tmpdir(), 'orca-acp-hosted-exit-'))
  const log = join(folder, 'prompts')
  const unreadable = join(folder, 'unreadable')
  const initialized = join(folder, 'initialized')
  writeFileSync(log, '')
  writeFileSync(initialized, '')
  const spec = {
    ...GAJAE_CODE_LAUNCH_SPEC,
    instructions: undefined,
    startSharedProcess: undefined,
    sharedToolProcess: undefined,
    endSessionHost: (_launch: unknown, _session: string, host: AcpSessionHost | undefined) =>
      sessionHost.end(host),
    dialect: {
      clientCapabilities: GAJAE_CODE_ACP_DIALECT.clientCapabilities,
      modelValues: GAJAE_CODE_ACP_DIALECT.modelValues,
      askCapabilities: GAJAE_CODE_ACP_DIALECT.askCapabilities,
      pauseOwnWork: GAJAE_CODE_ACP_DIALECT.pauseOwnWork,
      askFromNow: GAJAE_CODE_ACP_DIALECT.askFromNow,
      reactiveWakeups: GAJAE_CODE_ACP_DIALECT.reactiveWakeups,
      agentPhase: GAJAE_CODE_ACP_DIALECT.agentPhase,
      silentTurnRunning: GAJAE_CODE_ACP_DIALECT.silentTurnRunning,
      notification: GAJAE_CODE_ACP_DIALECT.notification,
      promptBusy: GAJAE_CODE_ACP_DIALECT.promptBusy,
      promptTaken: GAJAE_CODE_ACP_DIALECT.promptTaken,
      makeRoomForPrompt: GAJAE_CODE_ACP_DIALECT.makeRoomForPrompt,
      closesSession: true as const,
      sessionAttached: async (request: (method: string, params: unknown) => Promise<unknown>) => {
        await request('_test/attached', {})
        return true
      },
      sessionHost: async () => sessionHost.read?.() ?? { generation: 1 }
    }
  }
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    return {
      spec,
      command: process.execPath,
      prefixArgs: [],
      args: ['-e', AGENT, '--', log, unreadable, initialized, chat.goal ?? 'no-goal'],
      cwd: folder,
      env: {},
      envToDelete: [],
      fullAccess: false,
      resume: id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
    }
  }
  const connections: AcpAgentConnection[] = []
  let host: StructuredAgentSessionHost | undefined
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: folder,
    readProcessStartTime: async () => 1,
    connect: (input, options) => {
      const connection = createAcpAgentConnection(input, options)
      connections.push(connection)
      return connection
    },
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'gajae-code',
      agent: 'gajae-code',
      providerHandle: undefined,
      accountHome: { variable: 'GJC_CODING_AGENT_DIR', path: folder }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(
    () => rm(folder, { recursive: true, force: true }),
    () => rig.dispose(),
    () => router.closeAll()
  )
  const send = async (text: string, options?: { model: string }) => {
    const body = hostTestMessage(text)
    const id = hostTestOperationId()
    const fields = { body: agentSessionMessagePayload(body), ...(options ? { options } : {}) }
    const envelope = rig.envelope(fields, 'agentSession.send', id)
    const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
    const sent = await rig.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
      ...fields,
      body,
      userSend: true
    })
    expect(sent).toMatchObject({ ok: true })
    return id
  }
  const items = async () => {
    const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history refused')
    }
    return history.page.items.map(({ body }) => body)
  }
  const lines = (path: string) => () => readFileSync(path, 'utf8').split('\n').filter(Boolean)
  return {
    send,
    queued: rig.drafts,
    submission: rig.submission,
    /** The send a queued message was last handed over as. */
    handoff: rig.handoff,
    delivered: lines(log),
    /** Who asks for permission, per agent process started. */
    askedBy: lines(initialized),
    /** The permission mode the running agent is reported in; null when Orca reports none. */
    reportedMode: async () =>
      (await rig.host.readOptions(HOST_TEST_SESSION)).current.reportedPermissionMode,
    stop: async () => {
      const envelope = rig.envelope({}, 'agentSession.cancel', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      return rig.host.cancel(QUEUED_RIG_CALLER, {
        envelope: { ...envelope, expectedRuntimeFence: runtimeFence }
      })
    },
    pickPermission: async (value: AgentChatPermissionChoice) => {
      const fields = { key: 'permissionMode', value }
      const envelope = rig.envelope(fields, 'agentSession.setOption', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      const picked = await rig.host.setOption(QUEUED_RIG_CALLER, {
        envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
        ...fields
      })
      expect(picked).toMatchObject({ ok: true })
    },
    turns: async () =>
      (await items()).flatMap((body) =>
        body.kind === 'turn' && 'state' in body ? [body.state] : []
      ),
    failures: async () =>
      (await items()).flatMap((body) =>
        body.kind === 'status' && 'failure' in body ? [body.failure?.kind] : []
      ),
    waitsForEnd: () =>
      Boolean(rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)?.child?.close),
    /** Ends the agent process, so the next message starts one. */
    evict: () => rig.host.close(HOST_TEST_SESSION, 'evict'),
    note: (line: string) => appendFileSync(log, `${line}\n`),
    closeSession: () => connections.at(-1)!.closeSession('hosted'),
    kill: () => process.kill(connections.at(-1)!.pid!, 'SIGKILL'),
    /** A Stop as the adapter gets it. */
    cancelTurn: (input: { turnId?: string; prompt?: { itemId: string } } = {}) =>
      adapter.cancelTurn({
        sessionId: HOST_TEST_SESSION,
        fence: rig.store.getRecord(HOST_TEST_SESSION)!.lease.runtimeFence,
        ...input
      }),
    /** Closes the protocol under a live process, as a broken pipe does. */
    lose: () => connections.at(-1)!['peer'].close(new Error('pipe broke')),
    stopStreaming: () => rmSync(`${log}.streaming`),
    /** The turn the agent runs by itself ends, and its next one is already streaming. */
    endOwnTurn: () => writeFileSync(`${log}.boundary`, ''),
    /** Sends as the composer does while a turn runs: held until the turn ends. */
    queue: async (text: string) => {
      const body = hostTestMessage(text)
      const fields = {
        body: agentSessionMessagePayload(body),
        delivery: 'queue-if-active' as const
      }
      const envelope = rig.envelope(fields, 'agentSession.send', hostTestOperationId())
      const { runtimeFence } = rig.store.getRecord(HOST_TEST_SESSION)!.lease
      const sent = await rig.host.send(QUEUED_RIG_CALLER, {
        envelope: { ...envelope, expectedRuntimeFence: runtimeFence },
        ...fields,
        body,
        userSend: true
      })
      expect(sent).toMatchObject({ ok: true, value: { queued: expect.anything() } })
    },
    set: (flag: 'slowopen' | 'refuseclose') => writeFileSync(`${log}.${flag}`, ''),
    unset: (flag: 'slowopen' | 'refuseclose') => rmSync(`${log}.${flag}`),
    forceClose: () => adapter.forceCloseSession(HOST_TEST_SESSION),
    breakReads: () => writeFileSync(unreadable, ''),
    fixReads: () => rmSync(unreadable)
  }
}

it('ends the run of a killed agent process only once its session has ended, then sends once', async () => {
  const ending = Promise.withResolvers<void>()
  let asked = 0
  const chat = await openChat({
    end: () => {
      asked += 1
      return ending.promise
    }
  })
  await chat.send('hold')
  await eventually(() => expect(chat.delivered()).toEqual(['hold']))
  chat.kill()
  await eventually(() => expect(asked).toBe(1))
  await chat.send('next')
  await eventually(() => expect(chat.waitsForEnd()).toBe(true))
  expect(await chat.failures()).toEqual([])

  chat.note('session ended')
  ending.resolve()
  await eventually(async () => expect(await chat.turns()).toEqual(['interrupted', 'completed']))
  expect(chat.delivered()).toEqual(['hold', 'session ended', 'next'])
})

it('says when that session could not be ended, sends nothing into it, and tries again', async () => {
  let stuck = true
  const chat = await openChat({
    end: async () => {
      if (stuck) {
        throw new Error('refused')
      }
    }
  })
  await chat.send('hold')
  await eventually(() => expect(chat.delivered()).toEqual(['hold']))
  chat.kill()
  await eventually(async () => expect(await chat.failures()).toContain('previousExitUnverifiable'))
  expect(await chat.turns()).toEqual(['interrupted'])

  const refused = await chat.send('next')
  await eventually(async () =>
    expect((await chat.submission(refused))?.dispatchState).toBe('rejected')
  )
  expect(chat.delivered()).toEqual(['hold'])

  stuck = false
  const again = await chat.send('next')
  await eventually(async () =>
    expect((await chat.submission(again))?.dispatchState).toBe('accepted')
  )
  expect(chat.delivered()).toEqual(['hold', 'next'])
})

it('returns a message as not delivered when the check before it fails, and never resends it', async () => {
  const chat = await openChat({ end: async () => undefined })
  await chat.send('first')
  await eventually(() => expect(chat.delivered()).toEqual(['first']))
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  chat.breakReads()
  const failed = await chat.send('second')
  await eventually(async () =>
    expect(await chat.submission(failed)).toMatchObject({
      dispatchState: 'rejected',
      rejection: { kind: 'notDelivered' }
    })
  )
  chat.fixReads()
  const again = await chat.send('second')
  await eventually(async () =>
    expect((await chat.submission(again))?.dispatchState).toBe('accepted')
  )
  expect(chat.delivered()).toEqual(['first', 'second'])
})

it.each([
  ['cannot be read', () => Promise.reject(new Error('unreadable'))],
  ['is not named', () => Promise.resolve(undefined)]
])('sends once when only its session host %s, and forgets the last one', async (_case, unknown) => {
  const ended: unknown[] = []
  const hooks: SessionHostHooks = { end: async (host) => void ended.push(host) }
  const chat = await openChat(hooks)
  await chat.send('first')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  hooks.read = unknown
  const sent = await chat.send('hold')
  await eventually(async () =>
    expect((await chat.submission(sent))?.dispatchState).toBe('accepted')
  )
  expect(chat.delivered()).toEqual(['first', 'hold'])
  chat.kill()
  await eventually(() => expect(ended).toEqual([undefined]))
})

it('still ends its session host after closeSession cleared the active session slot', async () => {
  const ended: unknown[] = []
  const chat = await openChat({ end: async (host) => void ended.push(host) })
  await chat.send('first')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))

  await chat.closeSession()
  chat.kill()
  await eventually(() => expect(ended).toEqual([{ generation: 1 }]))
})

it('pauses the goal on Stop before it ends the session, so a reopened chat waits', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('hold')
  await eventually(() => expect(chat.delivered()).toEqual(['hold']))
  expect(await chat.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
  await eventually(() => expect(chat.delivered()).toEqual(['hold', 'goal pause', 'session close']))
})

it('pauses a goal its Stop could not pause before the reopened chat sends', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'refuses-first-pause' })
  await chat.send('hold')
  await eventually(() => expect(chat.delivered()).toEqual(['hold']))
  expect(await chat.stop()).toMatchObject({ ok: true })
  await eventually(() => expect(chat.delivered()).toEqual(['hold', 'goal pause', 'session close']))
  await chat.send('next')
  await eventually(() =>
    expect(chat.delivered()).toEqual(['hold', 'goal pause', 'session close', 'goal pause', 'next'])
  )
})

it('pauses a goal Stopped after its connection was lost, before the reopened chat sends', async () => {
  const ending = Promise.withResolvers<void>()
  let asked = 0
  const chat = await openChat(
    {
      end: () => {
        asked += 1
        return ending.promise
      }
    },
    { goal: 'goal' }
  )
  await chat.send('hold')
  await eventually(() => expect(chat.delivered()).toEqual(['hold']))
  // The pipe breaks with the turn still running, and a Stop reaches the run before the chat hears.
  chat.lose()
  await expect(chat.cancelTurn()).rejects.toThrow('no live')
  await eventually(() => expect(asked).toBe(1))
  ending.resolve()
  // Until the chat hears of the loss, a send still goes to the lost run and comes back.
  await eventually(async () => expect(await chat.failures()).toEqual(['providerExited']))
  await chat.send('next')
  await eventually(() => expect(chat.delivered()).toEqual(['hold', 'goal pause', 'next']))
})

it('does not pause lost session own work for a stale named turn cancellation', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('hold')
  await eventually(() => expect(chat.delivered()).toEqual(['hold']))
  chat.lose()
  await expect(chat.cancelTurn({ turnId: 'stale-turn' })).rejects.toThrow('no live')
  await eventually(async () => expect(await chat.failures()).toEqual(['providerExited']))
  await chat.send('next')
  await eventually(() => expect(chat.delivered()).toContain('next'))
  expect(chat.delivered()).not.toContain('goal pause')
})

it('ends the host of a starting session before finishing its exited run', async () => {
  const children = new AcpStructuredChildren(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the spec is read by the exit stop path.
    { spec: GAJAE_CODE_LAUNCH_SPEC } as never
  )
  const closeGate = Promise.withResolvers<boolean>()
  const close = vi.fn(() => closeGate.promise)
  const session = {
    sessionId: 'starting-exit',
    fence: 1,
    acquisitionGeneration: 'gen-starting',
    spec: GAJAE_CODE_LAUNCH_SPEC,
    lane: null,
    turns: null,
    closeRequested: false,
    failureClose: null,
    journalClosed: null,
    ended: false,
    exitObservedAt: null,
    dispose: vi.fn(),
    connection: {
      leavesSession: true,
      close,
      lastCloseResult: null,
      exitStatus: null,
      stderrTail: () => ''
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unready child's exit path reads these fields.
  const child = session as never
  children.sessions.set('starting-exit', child)
  endExitedAcpRun(children, child, 100)
  expect(children.sessions.get('starting-exit')).toBe(session)
  await eventually(() => expect(close).toHaveBeenCalledOnce())
  closeGate.resolve(true)
  await eventually(() => expect(children.sessions.has('starting-exit')).toBe(false))
  expect(session.ended).toBe(true)
})

it('retains a starting session whose host was not proven ended by its exit', async () => {
  const children = new AcpStructuredChildren(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the spec is read by the exit stop path.
    { spec: GAJAE_CODE_LAUNCH_SPEC } as never
  )
  const close = vi.fn(async () => false)
  const session = {
    sessionId: 'starting-unproven',
    fence: 1,
    acquisitionGeneration: 'gen-unproven',
    spec: GAJAE_CODE_LAUNCH_SPEC,
    lane: null,
    turns: null,
    closeRequested: false,
    failureClose: null,
    journalClosed: null,
    ended: false,
    exitObservedAt: null,
    dispose: vi.fn(),
    connection: {
      leavesSession: true,
      close,
      lastCloseResult: null,
      exitStatus: null,
      stderrTail: () => ''
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unready child's exit path reads these fields.
  const child = session as never
  children.sessions.set('starting-unproven', child)
  endExitedAcpRun(children, child, 100)
  await eventually(() => expect(close).toHaveBeenCalledOnce())
  expect(children.sessions.get('starting-unproven')).toBe(session)
  expect(session.ended).toBe(false)
})

it('shows a turn the agent runs silently after reporting idle, until it stops streaming', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('silent')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'running']))
  chat.stopStreaming()
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'completed']))
})

it('sends to a goal left idle without pausing and resuming it', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('first')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  await chat.send('next')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'completed']))
  expect(chat.delivered()).toEqual(['first', 'next'])
})

it('lets Stop pause the goal while that silent turn runs', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('silent')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'running']))
  expect(await chat.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
  await eventually(() =>
    expect(chat.delivered()).toEqual(['silent', 'goal pause', 'session close'])
  )
})

it.each([
  ['first open', {}],
  ['reopening', { sessionId: 'hosted' }]
])('ends the session a close during the %s could not yet name', async (_name, saved) => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-acp-hosted-open-'))
  const log = join(folder, 'log')
  writeFileSync(log, '')
  writeFileSync(`${log}.slowopen`, '')
  const args = ['-e', AGENT, '--', log, join(folder, 'unreadable'), join(folder, 'who'), 'goal']
  const connection = createAcpAgentConnection(
    { command: process.execPath, args, cwd: folder, env: {} },
    { closesSession: true }
  )
  disposals.push(() => rm(folder, { recursive: true, force: true }))
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  const opened = connection.start({ cwd: folder, mcpServers: [], ...saved }).catch(() => undefined)
  await eventually(() => expect(lines()).toEqual(['opening']))
  await connection.close()
  await opened
  expect(lines()).toEqual(['opening', 'session close'])
  await expect(connection.start({ cwd: folder, mcpServers: [] })).rejects.toThrow('closing')
})

it('reopens a chat whose close during a reopening could not end the session', async () => {
  let refusals = 1
  const chat = await openChat(
    {
      end: async () => {
        if (refusals-- > 0) {
          throw new Error('the host is busy')
        }
      }
    },
    { goal: 'goal' }
  )
  await chat.send('one')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  await chat.evict()
  chat.set('slowopen')
  chat.set('refuseclose')
  await chat.send('two')
  await eventually(() => expect(chat.delivered()).toContain('opening'))
  await chat.forceClose()
  chat.unset('slowopen')
  chat.unset('refuseclose')
  await chat.send('three')
  await eventually(() => expect(chat.delivered()).toContain('three'))
})

/** A goal chat inside a turn the goal runs by itself, printing nothing. */
async function openSilentGoalTurn() {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('silent')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'running']))
  return chat
}

/** The sends of `message` the agent was given. */
const sentAs = (chat: Awaited<ReturnType<typeof openChat>>, message: string) =>
  chat.delivered().filter((line) => line === message)

it('shows a silent turn the agent reports before it answers the prompt that preceded it', async () => {
  const chat = await openChat({ end: async () => undefined }, { goal: 'goal' })
  await chat.send('early-idle')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'running']))
})

it('delivers a queued message once, at the next boundary of the turns a goal runs', async () => {
  const chat = await openSilentGoalTurn()
  await chat.queue('later')
  chat.endOwnTurn()
  await eventually(() => expect(chat.delivered().at(-1)).toBe('goal pause'))
  expect(sentAs(chat, 'later')).toEqual([])
  chat.stopStreaming()
  await eventually(() => expect(sentAs(chat, 'later')).toEqual(['later']))
  await eventually(async () => expect(await chat.queued()).toEqual([]))
  await eventually(async () => expect(await chat.turns()).not.toContain('running'))
  expect(sentAs(chat, 'later')).toEqual(['later'])
})

it('delivers a message queued during a silent goal turn, which no later end reports', async () => {
  const chat = await openSilentGoalTurn()
  await chat.queue('later')
  await eventually(() => expect(chat.delivered().at(-1)).toBe('goal pause'))
  expect(sentAs(chat, 'later')).toEqual([])
  chat.stopStreaming()
  await eventually(() => expect(sentAs(chat, 'later')).toEqual(['later']))
  await eventually(async () => expect(await chat.queued()).toEqual([]))
  await eventually(async () => expect(await chat.turns()).not.toContain('running'))
  expect(sentAs(chat, 'later')).toEqual(['later'])
})

it('delivers a queued message once whose connection is lost while it waits for the goal turn', async () => {
  const chat = await openSilentGoalTurn()
  await chat.queue('later')
  chat.endOwnTurn()
  await eventually(() => expect(chat.delivered().at(-1)).toBe('goal pause'))
  chat.lose()
  // Never sent, it goes back to its queue, which the reopened chat delivers.
  await eventually(() => expect(sentAs(chat, 'later')).toEqual(['later']))
  await eventually(async () => expect(await chat.queued()).toEqual([]))
})

it('keeps a queued message a Stop reaches while it waits for the goal turn to end', async () => {
  const chat = await openSilentGoalTurn()
  await chat.queue('later')
  chat.endOwnTurn()
  await eventually(() => expect(chat.delivered().at(-1)).toBe('goal pause'))
  expect(await chat.stop()).toMatchObject({ ok: true })
  await eventually(async () => expect(await chat.queued()).toMatchObject([{ state: 'waiting' }]))
  chat.stopStreaming()
  await chat.send('next')
  await eventually(async () => expect(await chat.queued()).toEqual([]))
  await eventually(() => expect(sentAs(chat, 'later')).toEqual(['later']))
})

/** A chat with a message GJC refused as busy, waiting for its own work to end. */
async function openChatRefusing(message: string) {
  const chat = await openChat({ end: async () => undefined })
  await chat.send('silent')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'running']))
  const id = await chat.send(message)
  await eventually(() => expect(sentAs(chat, message)).toHaveLength(1))
  return { ...chat, id }
}

it('queues a message again when Stop ends its wait for a busy agent', async () => {
  const chat = await openChatRefusing('busy')
  expect(await chat.stop()).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await chat.queued()).toMatchObject([{ messageId: chat.id, state: 'waiting' }])
  )
  expect(await chat.handoff(chat.id)).toMatchObject({ dispatchState: 'rejected' })
  chat.stopStreaming()
  await chat.send('next')
  await eventually(async () => expect(await chat.queued()).toEqual([]))
  await eventually(() => expect(sentAs(chat, 'busy')).toHaveLength(2))
})

it('accepts a message once the agent takes it, so a later Stop cannot send it twice', async () => {
  const chat = await openChatRefusing('busy hold')
  expect(await chat.handoff(chat.id)).toMatchObject({ dispatchState: 'pending' })
  chat.stopStreaming()
  await eventually(async () =>
    expect(await chat.handoff(chat.id)).toMatchObject({ dispatchState: 'accepted' })
  )
  expect(await chat.stop()).toMatchObject({ ok: true })
  await chat.send('next')
  await eventually(() => expect(chat.delivered()).toContain('next'))
  expect(sentAs(chat, 'busy hold')).toHaveLength(2)
  expect(await chat.queued()).toEqual([])
})

it('leaves a message Stopped before the agent took it for the person to send again', async () => {
  const chat = await openChat({ end: async () => undefined })
  await chat.send('silent')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'running']))
  const id = await chat.send('hang')
  await eventually(() => expect(sentAs(chat, 'hang')).toHaveLength(1))
  expect(await chat.stop()).toMatchObject({ ok: true })
  await eventually(async () =>
    expect(await chat.queued()).toMatchObject([{ messageId: id, state: 'returned' }])
  )
  chat.stopStreaming()
  await chat.send('next')
  await eventually(() => expect(chat.delivered()).toContain('next'))
  await eventually(async () => expect(await chat.turns()).not.toContain('running'))
  expect(sentAs(chat, 'hang')).toHaveLength(1)
  expect(await chat.queued()).toMatchObject([{ messageId: id, state: 'returned' }])
})

it('keeps a session host from outliving a close whose open answers late', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'orca-acp-hosted-late-open-'))
  const log = join(folder, 'log')
  writeFileSync(log, '')
  writeFileSync(`${log}.slowopen`, '')
  writeFileSync(`${log}.holdopen`, '')
  const args = ['-e', AGENT, '--', log, join(folder, 'unreadable'), join(folder, 'who'), 'goal']
  const connection = createAcpAgentConnection(
    { command: process.execPath, args, cwd: folder, env: {} },
    { closesSession: true }
  )
  disposals.push(() => rm(folder, { recursive: true, force: true }))
  const lines = () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  const opened = connection.start({ cwd: folder, mcpServers: [] }).catch(() => undefined)
  await eventually(() => expect(lines()).toEqual(['opening']))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const closed = connection.close()
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(closed).resolves.toBe(false)
  } finally {
    vi.useRealTimers()
  }
  rmSync(`${log}.holdopen`)
  await opened
  await eventually(() => expect(lines()).toEqual(['opening', 'session close']))
})

/** A chat saved in `mode` that has had one reply from an agent started for it. */
async function openChatIn(mode: AgentChatPermissionChoice, blocked = false) {
  const chat = await openChat({ end: async () => undefined })
  await chat.pickPermission(mode)
  setAgentFullAccessPolicy(() => blocked)
  await chat.evict()
  await chat.send('first')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  return chat
}

it.each([
  ['own', false, 'agent'],
  ['ask', false, 'prompt'],
  ['full-access', false, 'agent'],
  ['own', true, 'prompt'],
  ['full-access', true, 'prompt']
] as const)(
  'starts a %s chat (team blocks full access: %s) with permissions asked by %s',
  async (permissionMode, blocked, asked) => {
    const chat = await openChatIn(permissionMode, blocked)
    expect(chat.askedBy().at(-1)).toBe(asked)
  }
)

it.each([
  ['own', 'ask', ['agent', 'prompt']],
  ['full-access', 'ask', ['agent', 'prompt']],
  ['ask', 'own', ['prompt', 'agent']],
  ['ask', 'full-access', ['prompt']]
] as const)('switches a %s chat to %s', async (from, to, processes) => {
  const chat = await openChatIn(from)
  const before = chat.askedBy().length - 1
  await chat.pickPermission(to)
  await chat.send('second')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'completed']))
  expect(chat.askedBy().slice(before)).toEqual(processes)
})

it.each([
  ['own', false, null],
  ['own', true, 'ask'],
  ['ask', false, 'ask']
] as const)(
  'reports a %s chat (team blocks full access: %s) as running in %s',
  async (permissionMode, blocked, reported) => {
    const chat = await openChatIn(permissionMode, blocked)
    expect(await chat.reportedMode()).toBe(reported)
  }
)

it('tells a running unpinned session to ask once the team blocks full access', async () => {
  const cloud = { userId: 'u', cloudProfileId: 'c', email: 'a@example.test', linkedAt: 1 }
  const profile = { ...createDefaultLocalOrcaProfile(1), cloud: { ...cloud, activeOrgId: 'org' } }
  const observe = (allowed: boolean) =>
    observeActiveTeamSession('/orca', profile.id, {
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 2,
      identity: cloud,
      capabilities: {
        flags: { team_settings: true, 'agents.fullAccess': allowed },
        teamPolicy: { orgIds: ['org'] },
        refreshedAt: 1
      }
    })
  initializeActiveTeamProfile('/orca', profile)
  observe(true)
  const chat = await openChatIn('own')
  const before = chat.delivered().length
  observe(false)
  await eventually(() => expect(chat.delivered().slice(before)).toEqual(['permission_mode prompt']))
})

it('restarts a running chat on its own settings once the team blocks full access', async () => {
  const chat = await openChatIn('own')
  setAgentFullAccessPolicy(() => true)
  await chat.send('second')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed', 'completed']))
  expect(chat.askedBy().at(-1)).toBe('prompt')
})

it('keeps a message refused for an unagreed default model in the queue, to send again', async () => {
  const chat = await openChat({ end: async () => undefined })
  const refused = await chat.send('fix the login button', { model: 'mockhub/alpha' })
  await eventually(async () =>
    expect(await chat.queued()).toEqual([{ messageId: refused, state: 'returned' }])
  )
  expect(chat.delivered()).toEqual([])
})

it('waits for the host to end before the next message once closeSession has cleared the slot', async () => {
  const ending = Promise.withResolvers<void>()
  let asked = 0
  const chat = await openChat({
    end: () => {
      asked += 1
      return ending.promise
    }
  })
  await chat.send('first')
  await eventually(async () => expect(await chat.turns()).toEqual(['completed']))
  await chat.closeSession()
  chat.kill()
  await eventually(() => expect(asked).toBe(1))
  await chat.send('next')
  await eventually(() => expect(chat.waitsForEnd()).toBe(true))
  expect(chat.delivered()).toEqual(['first'])
  chat.note('session ended')
  ending.resolve()
  await eventually(() => expect(chat.delivered()).toEqual(['first', 'session ended', 'next']))
})
