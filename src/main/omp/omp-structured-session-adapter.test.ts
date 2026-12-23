import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { conversationCommandReply } from '../../shared/native-chat/input/commands/structured-conversation-command-hold'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { AcpScriptedAgent } from '../acp/process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../acp/process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from '../acp/session/acp-structured-agent-definitions'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../native-chat/agent-session-wire/providers/structured-agent-registry'
import { OmpStructuredSessionAdapter } from './omp-structured-session-adapter'

const disposals: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

// A real child can exit abnormally after its final reply, or lose the reply entirely.
const rpc = `
const lines = require('node:readline').createInterface({ input: process.stdin })
lines.on('line', line => {
  const { id, type } = JSON.parse(line)
  if (type === 'clear_context' && process.env.LOSE_REPLY) process.exit(2)
  const success = !['ORCA_TERMINAL_HANDLE', 'ORCA_PANE_KEY', 'ORCA_AGENT_LAUNCH_TOKEN',
    'ORCA_AGENT_SESSION_SPAWN_TOKEN', 'REMOVED'].some(key => key in process.env)
  console.log(JSON.stringify({ type: 'response', id, success, command: type,
    data: { sessionId: process.argv[process.argv.indexOf('--session') + 1], sessionFile: 'session.jsonl' } }))
})
process.exitCode = 3
`

async function openChat() {
  const spec = acpLaunchSpecFor('omp')!
  let host: StructuredAgentSessionHost | undefined
  let failStart = false
  let loseReply = false
  let sequence = 0
  const launch = async () => ({
    spec,
    command: process.execPath,
    prefixArgs: ['-e', rpc, '--'],
    args: [],
    cwd: tmpdir(),
    env: {
      ORCA_TERMINAL_HANDLE: 'parent',
      ORCA_PANE_KEY: 'pane',
      ORCA_AGENT_LAUNCH_TOKEN: 'launch',
      ORCA_AGENT_SESSION_SPAWN_TOKEN: 'spawn',
      REMOVED: 'remove',
      LOSE_REPLY: loseReply ? 'yes' : ''
    },
    envToDelete: ['REMOVED'],
    fullAccess: false,
    resume: null
  })
  const adapter = new OmpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: launch,
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    connect: (input, options) => {
      const agent = new AcpScriptedAgent()
      agent.on('initialize', (request) =>
        agent.reply(request, {
          protocolVersion: 1,
          agentInfo: { name: 'omp', title: 'omp', version: '19.8.11' },
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      agent.on('session/new', (request) => {
        if (failStart) {
          agent.fail(request, -32603, 'session unavailable')
        } else {
          agent.reply(request, { sessionId: `session-${++sequence}` })
        }
      })
      return new FakeAcpChild(input, options, agent)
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
      provider: 'omp',
      agent: 'omp',
      providerHandle: undefined,
      accountHome: { variable: 'PI_CODING_AGENT_DIR', path: join(tmpdir(), 'agent-account') }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
  })
  const record = () => rig.store.getRecord(HOST_TEST_SESSION)!
  const operation = (command: 'new' | 'clear') => {
    const envelope = {
      ...rig.envelope({ command }, 'agentSession.conversationCommand', hostTestOperationId()),
      expectedRuntimeFence: record().lease.runtimeFence
    }
    return () => rig.host.conversationCommand(QUEUED_RIG_CALLER, { command, envelope })
  }
  return {
    record,
    operation,
    setFailStart: (fail: boolean) => {
      failStart = fail
    },
    setLoseReply: (lose: boolean) => {
      loseReply = lose
    }
  }
}

it('keeps a committed boundary on startup failure and retries only the missing OMP start', async () => {
  const chat = await openChat()
  const previous = chat.record().providerHandleChain.at(-1)?.handle.nativeId
  chat.setFailStart(true)
  const start = chat.operation('new')
  const failed = await start()
  if (!failed.ok) {
    throw new Error(failed.refusal.message)
  }
  expect(conversationCommandReply(failed.value, { startFailures: [] })).toMatchObject({
    accepted: true,
    error: expect.stringContaining('could not start')
  })
  const boundary = chat.record().providerContextBoundary
  expect(boundary).toBeDefined()
  expect(chat.record().conversationCommand?.command).toBe('clear')
  expect(chat.record().providerHandleChain).toEqual([])
  chat.setFailStart(false)
  const [resumed, joined] = await Promise.all([start(), start()])
  expect(joined).toMatchObject({ ok: true, replayed: true, value: { command: 'new' } })
  expect(joined).not.toHaveProperty('value.error')
  expect(resumed).toMatchObject({
    ok: true,
    replayed: true,
    value: { command: 'new', state: 'completed' }
  })
  expect(resumed).not.toHaveProperty('value.error')
  const current = chat.record().providerHandleChain.at(-1)?.handle.nativeId
  expect(current).toBeDefined()
  expect(current).not.toBe(previous)
  expect(await start()).toMatchObject({ ok: true, replayed: true })
  expect(chat.record().providerContextBoundary).toEqual(boundary)
  expect(chat.record().providerHandleChain.at(-1)?.handle.nativeId).toBe(current)
})

it('commits an acknowledged OMP reset after abnormal exit without passing parent identity', async () => {
  const chat = await openChat()
  expect(await chat.operation('new')()).toMatchObject({ ok: true, value: { command: 'new' } })
  const before = chat.record()
  expect(before.providerHandleChain.at(-1)?.handle.nativeId).toBeDefined()
  const clear = chat.operation('clear')
  expect(await clear()).toMatchObject({ ok: true, value: { command: 'clear' } })
  expect(chat.record().providerContextBoundary).not.toEqual(before.providerContextBoundary)
  expect(chat.record().providerHandleChain).toEqual(before.providerHandleChain)
  expect(await clear()).toMatchObject({ ok: true, replayed: true })
})

it('does not repeat a reset whose reply was lost', async () => {
  const chat = await openChat()
  await chat.operation('new')()
  const before = chat.record().providerContextBoundary
  chat.setLoseReply(true)
  const clear = chat.operation('clear')
  await expect(clear()).rejects.toThrow('before confirming')
  chat.setLoseReply(false)
  expect(await clear()).toMatchObject({
    ok: false,
    refusal: { code: 'agent_session_operation_unknown' }
  })
  expect(chat.record().providerContextBoundary).toEqual(before)
})
