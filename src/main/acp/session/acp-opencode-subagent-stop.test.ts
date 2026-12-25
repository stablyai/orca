import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { isSubagentBlock } from '../../../shared/native-chat/native-chat-types'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { AgentStatusStructuredSessionSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import {
  AcpScriptedAgent,
  type FakeFrame
} from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'ses_opencode_subagent_stop'
const CHILD_ID = 'ses_child_stop_1'
const SUBAGENT_ROW_ID = `orca:subagent%3A${CHILD_ID}`

let cleanup = async () => {}

afterEach(async () => {
  await cleanup()
  cleanup = async () => {}
})

/** A chat whose turn has ended while one background subagent still runs. */
async function startChatWithSubagent() {
  const spec = acpLaunchSpecFor('opencode')
  if (!spec) {
    throw new Error('OpenCode has no ACP launch spec')
  }

  const server = new AgentHookServer()
  let agent: AcpScriptedAgent | undefined
  let host: StructuredAgentSessionHost | undefined
  let landedSubject: AgentStatusStructuredSessionSubject | undefined
  const closedSessions: unknown[] = []
  let replyToClose = (reply: () => void): void => reply()
  const promptReceived = Promise.withResolvers<FakeFrame>()
  const rootTurnEnded = Promise.withResolvers<void>()
  const childLive = Promise.withResolvers<void>()
  const childRefined = Promise.withResolvers<void>()

  const launch = async (providerHandle?: unknown) => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: providerHandle
      ? {
          sessionId: SESSION,
          key: `acp:opencode:${SESSION}`,
          mayBeUnsaved: async () => false,
          lossKeys: []
        }
      : null
  })

  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: ({ identity }) => launch(identity.providerHandle),
    readLaunch: (identity) => launch(identity.providerHandle),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 1,
    connect: (input, options) => {
      const current = new AcpScriptedAgent()
      agent = current
      current.on('initialize', (req) =>
        current.reply(req, {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, sessionCapabilities: { close: {} } }
        })
      )
      current.on('session/new', (req) => current.reply(req, { sessionId: SESSION }))
      current.on('session/prompt', (req) => promptReceived.resolve(req))
      // OpenCode2 replies {} to session/close without emitting child_update interrupted.
      current.on('session/close', (req) => {
        closedSessions.push(req.params)
        replyToClose(() => current.reply(req, {}))
      })
      return new FakeAcpChild(input, options, current)
    },
    onDispatchSettledLate: (settlement) => host?.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event),
    onChildWorkEvidence: (sessionId, evidence, producer) =>
      host?.publishChildWorkEvidence(sessionId, evidence, producer)
  })

  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider: 'opencode',
      agent: 'opencode',
      providerHandle: undefined,
      accountHome: { kind: 'opencode', locator: { kind: 'unmanaged' } }
    },
    hostDeps: {
      agents: registry,
      adapter: router,
      statusSink: {
        withSavedStatusGroup: (visit) => server.withSavedStructuredStatusGroup(visit),
        publish: (summary, subject) => {
          landedSubject = subject
          server.ingestStructuredStatus(summary, subject)
        },
        forget: (subject) => server.dropStructuredStatus(subject),
        publishChildWork: (subject, evidence, provider, authority) => {
          landedSubject = subject
          const outcome = server.structuredChildWork.ingest(subject, evidence, provider, authority)
          const views = server.structuredChildWork.views(subject)
          if (views.some((v) => v.providerId === CHILD_ID && v.membership === 'live')) {
            childLive.resolve()
          }
          if (
            views.some(
              (v) =>
                v.providerId === CHILD_ID && v.membership === 'settled' && v.outcome === 'succeeded'
            )
          ) {
            childRefined.resolve()
          }
          return outcome
        },
        readChildWork: (subject) => server.structuredChildWork.views(subject),
        readChildWorkRecords: (subject) => server.structuredChildWork.records(subject),
        readChildWorkHandles: (subject) => server.structuredChildWork.handles(subject),
        readCommandDetail: (subject, childWorkId) =>
          server.structuredChildWork.commandDetail(subject, childWorkId)
      }
    }
  })
  host = rig.host
  const unsubscribe = await host.subscribe({
    id: 'test-subagent-stop-view',
    sessionId: HOST_TEST_SESSION,
    emit: (frame) => {
      if (frame.type !== 'batch') {
        return
      }
      const turns = frame.batch.items.flatMap((item) => readAgentJournalTurn(item.body) ?? [])
      if (turns.some((turn) => turn.state === 'completed')) {
        rootTurnEnded.resolve()
      }
    }
  })
  cleanup = async () => {
    unsubscribe()
    await router.closeAll()
    await rig.dispose()
    agent?.close()
  }

  const readSubagentBlock = async () => {
    const body = await rig.journal().reads.itemBody(SUBAGENT_ROW_ID)
    return body?.kind === 'message' ? (body.blocks.find(isSubagentBlock) ?? null) : null
  }
  const readSubagentLiveWork = async (): Promise<number | undefined> =>
    withTestAgentSessionDatabase(rig.root, (db) => {
      const row = db
        .prepare('SELECT live_work FROM journal_items WHERE session_id = ? AND item_id = ?')
        .get(HOST_TEST_SESSION, SUBAGENT_ROW_ID)
      return typeof row?.live_work === 'number' ? row.live_work : undefined
    })

  expect(await rig.send('Run a background subagent.').result).toMatchObject({ ok: true })
  const promptFrame = await promptReceived.promise
  if (!agent) {
    throw new Error('the agent never connected')
  }
  const scripted = agent

  const emitChild = (params: Record<string, unknown>) =>
    scripted.notify('opencode/session/child_update', {
      rootSessionId: SESSION,
      childSessionId: CHILD_ID,
      parentSessionId: SESSION,
      ...params
    })

  emitChild({ type: 'status', status: 'created', title: 'Audit worker' })
  emitChild({ type: 'status', status: 'running', title: 'Audit worker' })
  emitChild({
    type: 'update',
    title: 'Audit worker',
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'child-msg-1',
      content: { type: 'text', text: 'Completed audit summary' }
    }
  })
  await childLive.promise
  agent.notify('session/update', {
    sessionId: SESSION,
    update: {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'root-msg-1',
      content: { type: 'text', text: 'Started audit worker in the background.' }
    }
  })
  agent.reply(promptFrame, { stopReason: 'end_turn' })
  await rootTurnEnded.promise
  await host.flushStreamedEvents(HOST_TEST_SESSION)
  await host.drainStatusWrites()

  const subject = landedSubject
  if (!subject) {
    throw new Error('no child work was published')
  }
  expect(adapter.relayOpenWork(HOST_TEST_SESSION)).toEqual({
    task: [],
    subagent: [[CHILD_ID]]
  })
  expect(await readSubagentBlock()).toMatchObject({ id: CHILD_ID, state: 'working' })
  expect(await readSubagentLiveWork()).toBe(1)

  const cancelFields = { scope: 'background-tasks' as const, taskId: CHILD_ID }
  return {
    server,
    subject,
    closedSessions,
    emitChild,
    childRefined: childRefined.promise,
    readSubagentBlock,
    readSubagentLiveWork,
    onSessionClose: (handler: (reply: () => void) => void) => {
      replyToClose = handler
    },
    relayOpenWork: () => adapter.relayOpenWork(HOST_TEST_SESSION),
    stopChat: () => adapter.cancelTurn({ sessionId: HOST_TEST_SESSION, fence: 1 }),
    stopSubagent: () =>
      rig.host.cancel(QUEUED_RIG_CALLER, {
        envelope: rig.envelope(cancelFields, 'agentSession.cancel', hostTestOperationId()),
        ...cancelFields
      }),
    settle: async () => {
      await rig.host.flushStreamedEvents(HOST_TEST_SESSION)
      await rig.host.drainStatusWrites()
    }
  }
}

describe('OpenCode subagent Stop acknowledgement', () => {
  it('settles provisionally on silent session/close and refines when a late child_update completes', async () => {
    const chat = await startChatWithSubagent()
    const { server, subject, closedSessions, emitChild, settle } = chat
    const { readSubagentBlock, readSubagentLiveWork } = chat

    const cancelResult = await chat.stopSubagent()
    expect(cancelResult).toMatchObject({ ok: true, value: { cancelled: true } })
    expect(closedSessions).toEqual([{ sessionId: CHILD_ID }])

    await settle()

    expect(server.structuredChildWork.views(subject)).toEqual([
      expect.objectContaining({
        providerId: CHILD_ID,
        membership: 'settled',
        outcome: 'cancelled'
      })
    ])
    expect(server.structuredChildWork.records(subject)).toEqual([
      expect.objectContaining({
        membership: 'settled',
        outcome: 'cancelled',
        outcomeBasis: 'stop-acknowledged'
      })
    ])
    expect(await readSubagentBlock()).toMatchObject({
      id: CHILD_ID,
      state: 'stopped',
      outcomeBasis: 'stop-acknowledged'
    })
    expect(await readSubagentLiveWork()).toBe(0)
    expect(chat.relayOpenWork()).toEqual({ task: [], subagent: [] })

    // A late child_update completion refines the provisional stop to completed.
    emitChild({ type: 'status', status: 'completed', title: 'Audit worker' })
    await chat.childRefined
    await settle()

    expect(server.structuredChildWork.views(subject)).toEqual([
      expect.objectContaining({
        providerId: CHILD_ID,
        membership: 'settled',
        outcome: 'succeeded',
        lastMessage: 'Completed audit summary'
      })
    ])
    const refinedRecords = server.structuredChildWork.records(subject)
    expect(refinedRecords).toEqual([
      expect.objectContaining({
        membership: 'settled',
        outcome: 'succeeded',
        lastMessage: 'Completed audit summary'
      })
    ])
    expect(refinedRecords[0]?.outcomeBasis).toBeUndefined()
    expect(await readSubagentBlock()).toMatchObject({
      id: CHILD_ID,
      state: 'completed',
      lastMessage: 'Completed audit summary'
    })
    expect(await readSubagentLiveWork()).toBe(0)
  })

  it('keeps a rerun live when the Stop reply for the earlier run arrives late', async () => {
    const chat = await startChatWithSubagent()
    const { server, subject, closedSessions, emitChild } = chat
    // OpenCode reruns one child session under the same id (opencode-v2-subagent-rerun.jsonl).
    chat.onSessionClose((reply) => {
      emitChild({ type: 'status', status: 'completed', title: 'Audit worker' })
      emitChild({ type: 'status', status: 'running', title: 'Audit worker' })
      reply()
    })

    expect(await chat.stopSubagent()).toMatchObject({ ok: true, value: { cancelled: true } })
    await chat.settle()
    expect(chat.relayOpenWork()).toEqual({ task: [], subagent: [[CHILD_ID]] })
    expect(server.structuredChildWork.views(subject)).toContainEqual(
      expect.objectContaining({ providerId: CHILD_ID, membership: 'live' })
    )

    chat.onSessionClose((reply) => reply())
    await chat.stopChat()
    expect(closedSessions).toEqual([{ sessionId: CHILD_ID }, { sessionId: CHILD_ID }])

    expect(await chat.stopSubagent()).toMatchObject({ ok: true, value: { cancelled: true } })
    await chat.settle()
    expect(chat.relayOpenWork()).toEqual({ task: [], subagent: [] })
    expect(server.structuredChildWork.views(subject)).not.toContainEqual(
      expect.objectContaining({ membership: 'live' })
    )
  })
})
