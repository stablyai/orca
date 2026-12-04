import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { providerRequestTimeoutOf } from '../../../provider-process/provider-request-timeout'
import { AcpStructuredLane } from '../../journal/acp-structured-lane'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { AcpScriptedAgent } from '../../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../../process/testing/acp-scripted-connection.test-fixture'
import { ACP_REOPEN_FAILURE_TTL_MS } from './acp-reopen-breaker'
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
afterEach(() => {
  for (const agent of opened.splice(0)) {
    agent.close()
  }
})

let chats = 0
/** A chat with a saved Antigravity session; each `start` is a fresh agent process, as a send's is. */
function savedChat(spec: AcpLaunchSpec = ANTIGRAVITY_LAUNCH_SPEC) {
  const sessionId = `chat-${(chats += 1)}`
  const clock = { now: 1_000 }
  const start = async (resume: Resume) => {
    const agent = new AcpScriptedAgent()
    opened.push(agent)
    agent.on('initialize', (frame) =>
      agent.reply(frame, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    const connection = new FakeAcpChild(
      { command: 'agy', args: [], cwd: tmpdir(), env: {} },
      {},
      agent
    )
    const child = { ended: false, closeRequested: false, journalClosed: null, connection, spec }
    agent.on('session/resume', (frame) => resume(frame, agent, connection, child))
    agent.on('session/new', (frame) => agent.reply(frame, { sessionId: 'replacement', models }))
    let lane: AcpStructuredLane | undefined
    const input = {
      acquire: { identity: { sessionId }, fence: 2, permissionMode: 'own' },
      signal: new AbortController().signal,
      deps: { now: () => clock.now },
      launch: {
        spec,
        cwd: tmpdir(),
        env: {},
        resume: {
          sessionId: 'saved',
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
