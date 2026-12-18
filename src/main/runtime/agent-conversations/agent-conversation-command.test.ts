import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentConversationCommandResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { SqlAgentSessionJournal } from '../../native-chat/agent-session-journal/journal-sql-store'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'

const CHAT = testOrcaSessionId('7a2d3e4f-5b6c-4d7e-8f90-a1b2c3d4e5f6')
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

async function start() {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-clear-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  // A plugin's call, as the plugin host dispatches it: `assertActive` throws once approval is revoked.
  let approved = true
  const plugin = {
    key: 'test.control',
    name: 'Control',
    assertActive: () => {
      if (!approved) {
        throw new Error('plugin approval revoked')
      }
    }
  }
  const run = async (
    command: 'clear' | 'compact',
    asPlugin = false
  ): Promise<AgentConversationCommandResult> => {
    const response = await dispatcher.dispatch(
      {
        id: `rpc-${command}`,
        authToken: 'test-token',
        method: `agent.${command}`,
        params: { id: `orca_session_id:${CHAT}` }
      },
      asPlugin ? { plugin } : undefined
    )
    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent.clear and agent.compact answer this type
    return response.result as AgentConversationCommandResult
  }
  return {
    rig: current,
    clear: (asPlugin?: boolean) => run('clear', asPlugin),
    compact: (asPlugin?: boolean) => run('compact', asPlugin),
    revoke: () => {
      approved = false
    },
    restore: () => {
      approved = true
    }
  }
}

/** The host's agent stop, which a clear awaits under the chat's serialized admission. */
function hostStopAgent(rig: QueuedMessageTestRig) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host's private lifetime owns stopAgent; the spy wraps it.
  return Reflect.get(rig.host, 'lifetime') as {
    stopAgent: (...args: unknown[]) => Promise<unknown>
  }
}

it("clears an idle chat through its own /clear, with an envelope the chat's host accepts", async () => {
  const { rig: current, clear } = await start()
  expect(await clear()).toMatchObject({ status: 'done', command: 'clear', state: 'completed' })
  expect(current.store.getConversation(CHAT)?.conversationCommand).toMatchObject({
    command: 'clear',
    phase: 'committed'
  })
})

it('a working chat refuses the clear, and its conversation is left as it was', async () => {
  const { rig: current, clear } = await start()
  const id = await current.workingSend()
  await current.settleAccepted(id, 'turn-live')
  current.providerEvents().appendLifecycleBatch!(
    'turn-live:running',
    [
      {
        kind: 'item',
        identity: {
          provider: 'codex',
          threadId: HOST_TEST_THREAD,
          turnId: 'turn-live',
          ordinal: 0
        },
        body: {
          kind: 'turn',
          turnId: 'turn-live',
          userItemId: agentJournalSubmissionKey(id),
          state: 'running',
          startedAt: HOST_TEST_NOW
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
  expect(await clear()).toMatchObject({ status: 'refused', command: 'clear' })
  expect(current.store.getConversation(CHAT)?.conversationCommand).toBeUndefined()
})

it('a plugin revoked while the agent stops does not commit the clear', async () => {
  const { rig: current, clear, revoke, restore } = await start()
  const lifetime = hostStopAgent(current)
  const stopAgent = lifetime.stopAgent.bind(lifetime)
  const stop = vi.spyOn(lifetime, 'stopAgent').mockImplementation(async (...args) => {
    revoke()
    return stopAgent(...args)
  })
  await expect(clear(true)).rejects.toThrow('plugin approval revoked')
  expect(stop).toHaveBeenCalledTimes(1)
  expect(current.store.getConversation(CHAT)?.conversationCommand).toBeUndefined()

  // The refused clear holds nothing: once approved again, the chat clears.
  stop.mockImplementation(stopAgent)
  restore()
  expect(await clear(true)).toMatchObject({ status: 'done', state: 'completed' })
})

it('a plugin revoked before the serialized admission neither stops the agent nor clears', async () => {
  const { rig: current, clear, revoke } = await start()
  const stop = vi.spyOn(hostStopAgent(current), 'stopAgent')
  // Passes the runtime's check, then is revoked before the host's.
  let checks = 0
  vi.spyOn(current.host, 'conversationCommand').mockImplementationOnce((caller, params) => {
    checks += 1
    revoke()
    return current.host.conversationCommand(caller, params)
  })
  await expect(clear(true)).rejects.toThrow('plugin approval revoked')
  expect(checks).toBe(1)
  expect(stop).not.toHaveBeenCalled()
  expect(current.store.getConversation(CHAT)?.conversationCommand).toBeUndefined()
})

it('a plugin revoked before its compaction is admitted sends nothing', async () => {
  const { rig: current, compact, revoke } = await start()
  vi.spyOn(current.host, 'conversationCommand').mockImplementationOnce((caller, params) => {
    revoke()
    return current.host.conversationCommand(caller, params)
  })
  await expect(compact(true)).rejects.toThrow('plugin approval revoked')
  expect(await current.drafts(CHAT)).toEqual([])
  expect(current.dispatch).not.toHaveBeenCalled()
})

it('an idle compaction reports that it started, not that it finished', async () => {
  const { compact } = await start()
  expect(await compact()).toMatchObject({ status: 'done', command: 'compact', state: 'started' })
})

it("a working chat's compaction queues behind its turn, as its composer's does", async () => {
  const { rig: current, compact } = await start()
  const id = await current.workingSend()
  await current.settleAccepted(id, 'turn-live')
  current.providerEvents().appendLifecycleBatch!(
    'turn-live:running',
    [
      {
        kind: 'item',
        identity: {
          provider: 'codex',
          threadId: HOST_TEST_THREAD,
          turnId: 'turn-live',
          ordinal: 0
        },
        body: {
          kind: 'turn',
          turnId: 'turn-live',
          userItemId: agentJournalSubmissionKey(id),
          state: 'running',
          startedAt: HOST_TEST_NOW
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
  expect(await compact()).toMatchObject({ status: 'done', command: 'compact', state: 'queued' })
  expect(await current.drafts(CHAT)).toHaveLength(1)
})

/** Revokes the plugin as a journal write of `kind` enters the chat's lane, before it commits. */
function revokeAtJournalWrite(kind: string, revoke: () => void) {
  const write = SqlAgentSessionJournal.prototype.write
  vi.spyOn(SqlAgentSessionJournal.prototype, 'write').mockImplementation(function (
    this: SqlAgentSessionJournal,
    ...args: Parameters<SqlAgentSessionJournal['write']>
  ) {
    if (args[0].kind === kind) {
      revoke()
    }
    return write.apply(this, args)
  })
}

it("a plugin revoked while the clear waits in the chat's journal lane does not commit it", async () => {
  const { rig: current, clear, revoke } = await start()
  revokeAtJournalWrite('context-clear', revoke)
  await expect(clear(true)).rejects.toThrow('plugin approval revoked')
  expect(current.store.getConversation(CHAT)?.conversationCommand).toBeUndefined()
})

it('a plugin revoked while its compaction is being admitted sends nothing', async () => {
  const { rig: current, compact, revoke } = await start()
  revokeAtJournalWrite('submission', revoke)
  await expect(compact(true)).rejects.toThrow('plugin approval revoked')
  expect(current.dispatch).not.toHaveBeenCalled()
})
