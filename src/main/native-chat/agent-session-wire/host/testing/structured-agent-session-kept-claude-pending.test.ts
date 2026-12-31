import { afterEach, expect, it, vi, type Mock } from 'vitest'
import type * as Relays from '../../../../provider-relay/app-provider-relays'
import type * as RuntimeAttribution from '../../../../runtime/agent-session/records/agent-session-runtime-attribution'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonConnectionHandlers
} from '../../../../claude/claude-stream-json-connection'
import type { ClaudeKeptAgentConnection } from '../../../../claude/relay/claude-kept-agent-connection'
import { ClaudeStructuredSessionAdapter } from '../../../../claude/structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from '../../../../claude/structured/launch/claude-structured-launch-resolution'
import { resolveChatAutomationRun } from '../../../../automations/observation/automation-chat-run-observation'
import { readTestJournalSnapshot } from '../../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const relay = vi.hoisted(() => ({ kept: false, app: 0 }))

vi.mock('../../../../provider-relay/app-provider-relays', async (importOriginal) => {
  const real = await importOriginal<typeof Relays>()
  return {
    ...real,
    providerRelayRunLiveness: async (...args: Parameters<typeof real.providerRelayRunLiveness>) =>
      relay.kept ? 'kept' : real.providerRelayRunLiveness(...args),
    providerRelayKeptFromLastRun: (id: string) =>
      relay.kept || real.providerRelayKeptFromLastRun(id),
    keptRunningProviderRelayPid: (id: string) =>
      relay.kept ? 4242 : real.keptRunningProviderRelayPid(id),
    hasAttachedProviderRelay: (id: string) => relay.kept || real.hasAttachedProviderRelay(id)
  }
})

// A restarted app is another runtime, so the first one's agent counts as the last run's.
vi.mock(
  '../../../../runtime/agent-session/records/agent-session-runtime-attribution',
  async (importOriginal) => {
    const real = await importOriginal<typeof RuntimeAttribution>()
    return {
      ...real,
      agentSessionRuntimeIncarnation: () =>
        relay.kept ? `restarted-app-${relay.app}` : real.agentSessionRuntimeIncarnation()
    }
  }
)

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  relay.kept = false
  relay.app = 0
  await rig?.dispose()
  rig = undefined
})

type ScriptedAgent = {
  handlers: ClaudeStreamJsonConnectionHandlers
  sent: Record<string, unknown>[]
  close: Mock<() => Promise<boolean>>
}

function createScriptedClaude() {
  const agents: ScriptedAgent[] = []
  let app = 1
  const open = (own: number) =>
    new ClaudeStructuredSessionAdapter({
      resolveLaunch: async () => ({
        pathToClaudeCodeExecutable: '/usr/local/bin/claude',
        options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: THREAD },
        cwd: '/private-fixture/workspace',
        claudeConfigDir: '/private-fixture/claude',
        providerSessionId: THREAD,
        resumeLeafUuid: null,
        resumesTranscript: false,
        cliFlag: async () => 'supported' as const,
        continuesChain: agents.length > 0
      }),
      mintAcquisitionGeneration: () => `start-${agents.length}`,
      onDispatchSettledLate: (settlement) => {
        if (own === app) {
          void rig?.host.mutations.settleLateDispatch(settlement).catch(() => {})
        }
      },
      openConnection: async (_launch, handlers = {}) => {
        const sent: Record<string, unknown>[] = []
        const exitVerdict: ClaudeStreamJsonConnection['exitVerdict'] = {
          root: 'live',
          tree: 'live'
        }
        const close = vi.fn(async () => {
          if (exitVerdict.root === 'exited') {
            return true
          }
          exitVerdict.root = 'exited'
          exitVerdict.tree = 'exited'
          handlers.onExit?.(new Error('closed'), { expected: true })
          return true
        })
        agents.push({ handlers, sent, close })
        const connection: ClaudeStreamJsonConnection | ClaudeKeptAgentConnection = {
          pid: 4242,
          spawned: Promise.resolve(),
          get closed() {
            return exitVerdict.root === 'exited'
          },
          exitVerdict,
          send: async (message, beforeDispatch) => {
            await beforeDispatch?.()
            sent.push(message)
          },
          close,
          interrupt: async () => undefined,
          cancelAsyncMessage: async () => false,
          setModel: async () => {},
          setPermissionMode: async () => {},
          applyFlagSettings: async () => {},
          stopTask: async () => {},
          backgroundTask: async () => false,
          supportedModels: async () => [],
          mcpServerStatus: async () => [],
          getSettings: async () => ({}),
          renameSession: async () => {},
          initializationResult: async () => ({
            commands: [],
            output_style: 'default',
            available_output_styles: ['default'],
            models: [],
            account: { tokenSource: 'x' }
          }),
          getContextUsage: async () => ({
            categories: [],
            totalTokens: 0,
            maxTokens: 1,
            rawMaxTokens: 1,
            percentage: 0,
            model: 'm',
            isAutoCompactEnabled: true,
            memoryFiles: [],
            mcpTools: [],
            agents: []
          }),
          ...(relay.kept
            ? {
                kept: {
                  releaseOutput: () => {},
                  taskIds: [],
                  endedTaskIds: [],
                  workCarried: true,
                  confirmedMode: undefined,
                  ownSettings: false,
                  sparesTasks: true,
                  launchOutgrown: async () => undefined
                }
              }
            : {})
        }
        return connection
      }
    })
  let current = open(1)
  const adapter = new Proxy(current, {
    get: (_target, prop) => {
      const value: unknown = Reflect.get(current, prop, current)
      return typeof value === 'function' ? value.bind(current) : value
    },
    has: (_target, prop) => prop in current
  })
  return {
    adapter,
    agents,
    restart: () => {
      app += 1
      current = open(app)
    }
  }
}

it('keeps a silent reattached Claude alive on idle release until its answer finishes the run', async () => {
  const claude = createScriptedClaude()
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: { adapter: claude.adapter }
  })
  const session = () => rig!.host.collaboratorsForTests().sessions.get(SESSION)
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))

  const { id, result } = rig.send('the job')
  expect(await result).toMatchObject({ ok: true })
  await eventually(() => expect(claude.agents[0]!.sent).toHaveLength(1))
  expect((await rig.submission(id))?.dispatchState).toBe('pending')
  const uuid = claude.agents[0]!.sent[0]!.uuid
  expect(typeof uuid).toBe('string')

  relay.kept = true
  await rig.crashRestartHostFromDisk()
  claude.restart()
  expect(await rig.host.mutations.rebindKeptAgent(SESSION)).toBe('attached')
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))

  const kept = claude.agents[1]!
  const working = (await rig.host.currentWork(SESSION))?.working()
  await rig.host.releaseIdleSession(SESSION)
  const stopped = kept.close.mock.calls.length > 0
  expect({ working, stopped }).toEqual({ working: true, stopped: false })

  const say = (frame: Record<string, unknown>) =>
    kept.handlers.onMessage?.({ session_id: THREAD, parent_tool_use_id: null, ...frame })
  say({
    type: 'user',
    uuid,
    isReplay: true,
    message: { role: 'user', content: [{ type: 'text', text: 'the job' }] }
  })
  say({
    type: 'stream_event',
    uuid: 'o1',
    event: {
      type: 'message_start',
      message: { id: 'm1', type: 'message', role: 'assistant', content: [] }
    }
  })
  say({
    type: 'assistant',
    uuid: 'a1',
    message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Report ready.' }] }
  })
  say({ type: 'stream_event', uuid: 'x1', event: { type: 'message_stop' } })
  say({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
    uuid: 'r1',
    user_message_uuid: uuid,
    user_message_uuids: [uuid]
  })
  say({ type: 'system', subtype: 'session_state_changed', state: 'idle', uuid: 'i1' })

  await eventually(async () => expect((await rig!.submission(id))?.dispatchState).toBe('accepted'))
  const run = resolveChatAutomationRun(
    await readTestJournalSnapshot(session()!.journal),
    id,
    'Claude'
  )
  expect(run.observation?.status).toBe('completed')

  await rig.host.releaseIdleSession(SESSION)
  expect(kept.close).toHaveBeenCalled()
  expect(claude.agents.reduce((count, agent) => count + agent.sent.length, 0)).toBe(1)
})

it('keeps Working, idle release, and queueing across a second restart before Claude answers', async () => {
  const claude = createScriptedClaude()
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    hostDeps: { adapter: claude.adapter }
  })
  const session = () => rig!.host.collaboratorsForTests().sessions.get(SESSION)
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))

  const { id, result } = rig.send('the job')
  expect(await result).toMatchObject({ ok: true })
  await eventually(() => expect(claude.agents[0]!.sent).toHaveLength(1))
  const uuid = claude.agents[0]!.sent[0]!.uuid
  expect(typeof uuid).toBe('string')

  relay.kept = true
  relay.app = 1
  await rig.crashRestartHostFromDisk()
  claude.restart()
  expect(await rig.host.mutations.rebindKeptAgent(SESSION)).toBe('attached')
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))

  relay.app = 2
  await rig.crashRestartHostFromDisk()
  claude.restart()
  expect(await rig.host.mutations.rebindKeptAgent(SESSION)).toBe('attached')
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))

  const kept = claude.agents[2]!
  const working = (await rig.host.currentWork(SESSION))?.working()
  await rig.host.releaseIdleSession(SESSION)
  const stopped = kept.close.mock.calls.length > 0
  const followUp = rig.send('next', 'queue-if-active', {
    fence: rig.store.getRecord(SESSION)!.lease.runtimeFence
  })
  const followUpResult = await followUp.result
  expect(followUpResult).toMatchObject({ ok: true })
  expect({
    working,
    stopped,
    drafts: await rig.drafts(),
    sentAfterSecondRestart: kept.sent.length
  }).toEqual({
    working: true,
    stopped: false,
    drafts: [{ messageId: followUp.id, state: 'waiting' }],
    sentAfterSecondRestart: 0
  })

  const say = (frame: Record<string, unknown>) =>
    kept.handlers.onMessage?.({ session_id: THREAD, parent_tool_use_id: null, ...frame })
  say({
    type: 'user',
    uuid,
    isReplay: true,
    message: { role: 'user', content: [{ type: 'text', text: 'the job' }] }
  })
  say({
    type: 'assistant',
    uuid: 'a1',
    message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'Report ready.' }] }
  })
  say({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'ok',
    uuid: 'r1',
    user_message_uuid: uuid,
    user_message_uuids: [uuid]
  })
  say({ type: 'system', subtype: 'session_state_changed', state: 'idle', uuid: 'i1' })

  await eventually(async () => expect((await rig!.submission(id))?.dispatchState).toBe('accepted'))
  const run = resolveChatAutomationRun(
    await readTestJournalSnapshot(session()!.journal),
    id,
    'Claude'
  )
  expect(run.observation?.status).toBe('completed')
  await eventually(() => expect(kept.sent).toHaveLength(1))
})
