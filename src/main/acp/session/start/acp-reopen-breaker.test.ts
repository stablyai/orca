import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import type { ProviderProcessExit } from '../../../provider-process/managed-provider-process'
import { providerRequestTimeoutOf } from '../../../provider-process/provider-request-timeout'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { AcpScriptedAgent } from '../../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'
import type { AcpSharedServerProcess } from '../../shared-server/acp-shared-server-types'
import {
  AcpAgentError,
  AcpAgentExitedError,
  AcpRequestTimeoutError,
  markAcpAuthenticateFailure
} from '../../transport/acp-errors'
import { ACP_REOPEN_FAILURE_TTL_MS, acpReopenBreaker } from './acp-reopen-breaker'
import { initializeAcpStructuredSession } from './acp-structured-handshake'

type Frame = Parameters<Parameters<AcpScriptedAgent['on']>[1]>[0]
type Resume = (
  frame: Frame,
  agent: AcpScriptedAgent,
  connection: FakeAcpChild,
  child: { closeRequested: boolean }
) => void

const models = {
  currentModelId: 'gemini-4-carbon',
  availableModels: [{ modelId: 'gemini-4-carbon', name: 'c' }]
}
const reopens: Resume = (frame, agent) => agent.reply(frame, { models })
const hangs: Resume = () => {}
const exits: Resume = (_frame, _agent, connection) => connection.exit()
/** Orca closing the chat ends the agent mid-reopen. */
const closedByOrca: Resume = (_frame, _agent, connection, child) => {
  child.closeRequested = true
  connection.exit()
}
const outage: Resume = (frame, agent) =>
  agent.fail(frame, -32603, 'Internal error', { errorName: 'ServerUnavailable' })
/** A deadline short enough to wait out; production's is two minutes. */
const hasty: AcpLaunchSpec = {
  ...ANTIGRAVITY_LAUNCH_SPEC,
  reopenRecovery: { resumeTimeoutMs: 20 }
}

const opened: AcpScriptedAgent[] = []
const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const agent of opened.splice(0)) {
    agent.close()
  }
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

/** Where a start runs: by default a fresh agent process of its own, as a send's is; `shared` runs it
 *  on a lease of a server other chats share. `send` is the acquire signal every attempt of one send
 *  shares. */
type StartOn = {
  send?: AbortSignal
  shared?: { lease: unknown; agent: AcpScriptedAgent }
}

let chats = 0
/** A chat with a saved Antigravity session; each `start` is a fresh agent process, as a send's is. */
function savedChat(spec: AcpLaunchSpec = ANTIGRAVITY_LAUNCH_SPEC) {
  const sessionId = `chat-${(chats += 1)}`
  const clock = { now: 1_000 }
  const start = async (resume: Resume, on: StartOn = {}) => {
    const agent = on.shared?.agent ?? new AcpScriptedAgent()
    if (!on.shared) {
      opened.push(agent)
    }
    agent.on('initialize', (frame) =>
      agent.reply(frame, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    const solo = new FakeAcpChild({ command: 'agy', args: [], cwd: tmpdir(), env: {} }, {}, agent)
    const connection = on.shared?.lease ?? solo
    const child = { ended: false, closeRequested: false, journalClosed: null, connection, spec }
    agent.on('session/resume', (frame) => resume(frame, agent, solo, child))
    agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 'replacement', models }))
    let lane: AcpStructuredLane | undefined
    const input = {
      acquire: { identity: { sessionId }, fence: 2, permissionMode: 'own', signal: on.send },
      signal: new AbortController().signal,
      deps: { now: () => clock.now },
      launch: {
        spec,
        cwd: tmpdir(),
        env: {},
        resume: {
          sessionId: `saved-${sessionId}`,
          key: 'saved-key',
          cursor: '{"v":1,"auth":"agy-login","model":"gemini-4-carbon"}',
          mayBeUnsaved: async () => false,
          lossKeys: []
        }
      },
      connection,
      options: new AcpStructuredOptions(),
      prompts: { withdrawAll: () => {} },
      child,
      abandoned: () => false,
      lanes: {
        create: (providerSessionId: string) =>
          (lane = new AcpStructuredLane({
            sessionId,
            providerSessionId,
            agent: spec.agent,
            agentName: 'Antigravity',
            generation: 'generation-2',
            dialect: spec.dialect,
            sink: { tryAppendTransition: () => ({ accepted: true }) },
            logger: { warn: () => {}, error: () => {} },
            onFailed: () => {},
            onInputAccepted: () => {}
          })),
        clear: () => lane?.dispose(),
        finishLoad: () => null
      },
      onSettled: () => {},
      onSessionLost: () => {}
    }
    const outcome = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an in-memory handshake reads only the members above.
      input as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    ).then(
      (result) => ({ replaces: result.link?.replaces, error: undefined }),
      (error: unknown) => ({ replaces: undefined, error })
    )
    lane?.dispose()
    const sent = agent.frames.flatMap(({ method }) =>
      method === 'session/resume' || method === 'session/new' ? [method] : []
    )
    return { ...outcome, sent }
  }
  return { start, clock }
}

const replacement = { key: 'saved-key', reason: 'restore-failed-catch-up' }

it('replaces a saved session whose reopen hung, instead of reopening it on every send', async () => {
  const chat = savedChat(hasty)
  const first = await chat.start(hangs)
  expect(providerRequestTimeoutOf(first.error)).toEqual({ method: 'session/resume', timeoutMs: 20 })

  const second = await chat.start(hangs)
  expect(second.sent).toEqual(['session/new'])
  expect(second.replaces).toMatchObject(replacement)
})

it('replaces a saved session whose reopen ended the agent', async () => {
  const chat = savedChat()
  expect((await chat.start(exits)).replaces).toBeUndefined()

  const second = await chat.start(exits)
  expect(second.sent).toEqual(['session/new'])
  expect(second.replaces).toMatchObject(replacement)
})

it('keeps a saved session through one outage and replaces it in place when the outage repeats', async () => {
  const chat = savedChat()
  expect((await chat.start(outage)).error).toBeInstanceOf(Error)

  const second = await chat.start(outage)
  expect(second.sent.at(0)).toBe('session/resume')
  expect(second.sent.at(-1)).toBe('session/new')
  expect(second.replaces).toMatchObject(replacement)
})

it('forgets an outage once the saved session reopens', async () => {
  const chat = savedChat()
  await chat.start(outage)
  expect((await chat.start(reopens)).sent).toEqual(['session/resume'])

  const third = await chat.start(outage)
  expect(third.error).toBeInstanceOf(Error)
  expect(third.sent).not.toContain('session/new')
})

it('reopens the saved session again when the failure says nothing about it', async () => {
  // Orca's own close ends the agent, and an agent that never opted in keeps its reopen.
  const closed = savedChat()
  await closed.start(closedByOrca)
  expect((await closed.start(reopens)).sent).toEqual(['session/resume'])

  const { reopenRecovery: _optedOut, ...plain } = ANTIGRAVITY_LAUNCH_SPEC
  const optedOut = savedChat(plain)
  await optedOut.start(exits)
  expect((await optedOut.start(reopens)).sent).toEqual(['session/resume'])

  const stale = savedChat()
  await stale.start(exits)
  stale.clock.now += ACP_REOPEN_FAILURE_TTL_MS
  expect((await stale.start(reopens)).sent).toEqual(['session/resume'])
})

it("lets only a later send replace a saved session whose reopen ended the agent, not the same send's next attempt", async () => {
  const chat = savedChat()
  const send = new AbortController().signal
  expect((await chat.start(exits, { send })).replaces).toBeUndefined()
  // The host may run a send's start again once the agent's exit is proven: that attempt reopens.
  const again = await chat.start(exits, { send })
  expect(again.sent).toEqual(['session/resume'])
  expect(again.replaces).toBeUndefined()

  const later = await chat.start(reopens, { send: new AbortController().signal })
  expect(later.sent).toEqual(['session/new'])
  expect(later.replaces).toMatchObject(replacement)
})

/** A server several chats share, as Antigravity runs one; `crash` ends it without Orca asking. */
function sharedServer() {
  const agent = new AcpScriptedAgent()
  agent.on('initialize', (frame) =>
    agent.reply(frame, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }
    })
  )
  const listeners = new Set<(exit: ProviderProcessExit) => void>()
  let exitStatus: ProviderProcessExit | null = null
  const crash = () => {
    exitStatus ??= { code: 1, signal: null, processless: false }
    agent.close()
    listeners.forEach((listener) => listener(exitStatus!))
  }
  const process: AcpSharedServerProcess = {
    child: Object.assign(new EventEmitter(), {
      pid: 45_000,
      stdout: agent.stdout,
      stdin: agent.stdin,
      stderr: new PassThrough()
    }),
    get rootVerdict() {
      return exitStatus ? ('exited' as const) : ('live' as const)
    },
    spawnAbsence: null,
    get lastCloseResult() {
      return exitStatus ? { root: 'exited' as const, tree: 'exited' as const } : null
    },
    get exitStatus() {
      return exitStatus
    },
    stderrTail: () => '',
    onExit: (listener) => (exitStatus ? listener(exitStatus) : listeners.add(listener)),
    close: async () => {
      crash()
      return { root: 'exited', tree: 'exited' }
    }
  }
  return { agent, process, crash }
}

it('counts a shared server ending only against the saved session whose reopen it ended', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-reopen-breaker-shared-'))
  const server = sharedServer()
  const pool = new AcpSharedServerPool({
    sessionCloseTimeoutMs: 50,
    spawnProcess: () => server.process
  })
  cleanups.push(async () => {
    await pool.closeAll()
    await rm(home, { recursive: true, force: true })
  })
  const lease = async () => ({
    agent: server.agent,
    lease: await pool.open({
      agent: 'antigravity',
      dataDirectory: home,
      version: '1.5.22',
      launch: { command: 'agy', args: ['acp'], cwd: home, env: { HOME: home } },
      options: {}
    })
  })
  // One chat already reopened its session on the server; another chat's reopen is still pending.
  const running = savedChat()
  expect((await running.start(reopens, { shared: await lease() })).error).toBeUndefined()
  const reopening = savedChat()
  const pending = reopening.start(hangs, { shared: await lease() })
  await vi.waitFor(() =>
    expect(server.agent.frames.filter(({ method }) => method === 'session/resume')).toHaveLength(2)
  )
  server.crash()
  expect((await pending).error).toBeInstanceOf(Error)

  expect((await reopening.start(reopens)).sent).toEqual(['session/new'])
  expect((await running.start(reopens)).sent).toEqual(['session/resume'])
})

/** An exit, outage or reopen deadline the breaker would count, but for the excluded circumstance. */
const notCounted: [string, Partial<Parameters<typeof acpReopenBreaker>[0]>, Error][] = [
  ['a stopped start', { signal: AbortSignal.abort() }, new AcpAgentExitedError('agy exited')],
  [
    'an exit whose outcome the relay lost',
    {
      connection: {
        exited: true,
        exitStatus: { code: null, signal: null, processless: false, outcomeLost: true },
        lostBeforeExit: undefined
      }
    },
    new AcpAgentExitedError('agy exited')
  ],
  [
    'a failed sign-in request',
    {},
    markAcpAuthenticateFailure(
      new AcpAgentError(-32603, 'Internal error', { errorName: 'ServerUnavailable' })
    )
  ],
  ['a new session that timed out', {}, new AcpRequestTimeoutError('session/new', 50)],
  ['a prompt that timed out', {}, new AcpRequestTimeoutError('session/prompt', 50)]
]

it.each(notCounted)('never counts %s against the saved session', (_name, start, error) => {
  const breakerFor = (key: string) =>
    acpReopenBreaker({
      acquire: {},
      spec: ANTIGRAVITY_LAUNCH_SPEC,
      connection: {
        exited: true,
        exitStatus: { code: 0, signal: null, processless: false },
        lostBeforeExit: undefined
      },
      child: { closeRequested: false, journalClosed: null },
      signal: new AbortController().signal,
      abandoned: () => false,
      now: () => 1_000,
      key,
      ...start
    })!
  const key = `uncounted-${_name}`
  expect(breakerFor(key).failed(error)).toBe(false)
  const next = breakerFor(key)
  expect(next.skipsReopen).toBe(false)
  // Nor as a first outage: a real one now is still only the first.
  expect(
    next.failed(new AcpAgentError(-32603, 'Internal error', { errorName: 'ServerUnavailable' }))
  ).toBe(false)
})
