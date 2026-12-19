import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalConnectorClaim } from '../../../shared/agent-session/journal/agent-journal-bot-message-fields'
import type {
  AgentJournalMessageItem,
  AgentJournalTurnLifecycle
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { connectorReplyTurnOutcome } from '../../../shared/agent-session/journal/journal-connector-reply-turn'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { agentSessionMessagePayload } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { agentTurnVerdict } from '../../../shared/agent-status/lifecycle/agent-turn-outcome'
import { outcomeSentence } from '../../connector-cloud/connector-reply-outcome-sentence'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { conversationReplyFill } from '../../external-conversations/external-conversation-reply-fill'
import { ConnectorReplyRecovery } from '../../external-conversations/external-conversation-reply-recovery'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_SESSION,
  hostTestAttachParams,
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
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpSharedServerPool } from '../shared-server/acp-shared-server-pool'
import type { AcpSharedServerProcess } from '../shared-server/acp-shared-server-types'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const SESSION = 'native-acp-session'
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const SLACK = { source: 'slack', externalId: 'slack:T1:C1:1.2' }
const ACCOUNT = 'account-a'
const HOST_NAME = 'MacBook Pro'

function readParamString(params: unknown, key: string): string | undefined {
  if (typeof params !== 'object' || params === null) {
    return undefined
  }
  const value: unknown = Object.getOwnPropertyDescriptor(params, key)?.value
  return typeof value === 'string' ? value : undefined
}

function modeConfigOptions(currentValue = 'default') {
  return [
    {
      id: 'mode',
      category: 'mode',
      name: 'Permission mode',
      type: 'select' as const,
      currentValue,
      options: [
        { value: 'default', name: 'Default' },
        { value: 'bypass', name: 'Bypass' }
      ]
    }
  ]
}

function verdictOf(turn: AgentJournalTurnLifecycle) {
  return agentTurnVerdict({ state: turn.state, outcome: turn.outcome ?? null })
}

function replyOutcomeOf(turn: AgentJournalTurnLifecycle) {
  const outcome = verdictOf(turn)
  if (!outcome || outcome === 'unconfirmed') {
    throw new Error(`Expected a settled turn verdict, got state=${turn.state}`)
  }
  return connectorReplyTurnOutcome({ outcome, steered: turn.steered, prose: '', bot: false })
}

const disposals: (() => Promise<void>)[] = []

async function runAllCleanups(steps: (() => Promise<void> | void)[], label: string): Promise<void> {
  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, label)
  }
}

afterEach(async () => {
  await runAllCleanups(disposals.splice(0).toReversed(), 'Fixture disposal failed')
})

type OpenOptions = {
  provider?: 'antigravity' | 'cursor'
  autoCancel?: boolean
  recoveryCapsule?: true
  sharedPool?: {
    pool: AcpSharedServerPool
    agent: AcpScriptedAgent
  }
}

async function openChat(options: OpenOptions = {}) {
  const provider = options.provider ?? 'antigravity'
  const base = provider === 'antigravity' ? acpLaunchSpecFor('antigravity')! : CURSOR_LAUNCH_SPEC
  const spec = { ...base, resumePreference: 'resume' as const }
  const agents: AcpScriptedAgent[] = []
  let getHost: (() => StructuredAgentSessionHost) | undefined
  const appDataDir = await mkdtemp(join(tmpdir(), 'orca-acp-close-verdict-agy-'))
  disposals.push(() => rm(appDataDir, { recursive: true, force: true }))
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => {
    const id = input?.identity?.providerHandle?.nativeId
    const env: Record<string, string> =
      provider === 'antigravity' ? { ANTIGRAVITY_APP_DATA_DIR: appDataDir } : {}
    return {
      spec,
      command: spec.command,
      prefixArgs: [],
      args: [],
      cwd: tmpdir(),
      env,
      envToDelete: [],
      fullAccess: false,
      resume: id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
    }
  }
  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    const pendingPrompts = new Map<string, Parameters<AcpScriptedAgent['reply']>[0]>()
    next.on('initialize', (req) =>
      next.reply(req, {
        protocolVersion: 1,
        agentCapabilities: { sessionCapabilities: { resume: {} } }
      })
    )
    const listedModels = {
      currentModelId: 'gemini-4-neon-high',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
    }
    next.on('session/new', (req) =>
      next.reply(req, {
        sessionId: SESSION,
        models: listedModels,
        configOptions: modeConfigOptions()
      })
    )
    next.on('session/resume', (req) =>
      next.reply(req, {
        sessionId: SESSION,
        models: listedModels,
        configOptions: modeConfigOptions()
      })
    )
    next.on('session/set_config_option', (req) => {
      const value = readParamString(req.params, 'value') ?? 'default'
      next.reply(req, { configOptions: modeConfigOptions(value) })
    })
    next.on(PROMPT, (req) => {
      pendingPrompts.set(String(req.id), req)
    })
    if (options.autoCancel !== false) {
      next.on(CANCEL, () => {
        for (const [id, req] of pendingPrompts) {
          pendingPrompts.delete(id)
          next.reply(req, { stopReason: 'cancelled' })
        }
      })
    }
    agents.push(next)
    return next
  }
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 2_000,
    connect: (input, connectOptions) => new FakeAcpChild(input, connectOptions, makeAgent()),
    ...(options.sharedPool ? { sharedServerPool: options.sharedPool.pool } : {}),
    onDispatchSettledLate: (settlement) => getHost?.().settleLateDispatch(settlement),
    onEvent: (event) => getHost?.().handleAdapterEvent(event)
  })
  const registry = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    ...(options.recoveryCapsule ? { recoveryCapsule: true } : {}),
    attach: {
      provider,
      agent: provider,
      providerHandle: undefined,
      accountHome: {
        variable: provider === 'antigravity' ? 'GEMINI_HOME' : 'CURSOR_CONFIG_DIR',
        path: join(tmpdir(), 'agent-account')
      }
    },
    hostDeps: { agents: registry, adapter: router }
  })
  getHost = () => rig.host
  disposals.push(() =>
    runAllCleanups(
      [
        () => router.closeAll(),
        () => rig.dispose(),
        ...agents.map((scripted) => () => scripted.close())
      ],
      'Chat fixture disposal failed'
    )
  )

  const sendMessage = (
    text: string,
    extra: Partial<AgentJournalMessageItem> = {},
    sessionId = HOST_TEST_SESSION
  ) => {
    const body: AgentJournalMessageItem = { ...hostTestMessage(text), ...extra }
    const clientOperationId = hostTestOperationId()
    const fence = rig.store.getRecord(sessionId)!.lease.runtimeFence
    const fields = { body: agentSessionMessagePayload(body) }
    const sent = rig.envelope(fields, 'agentSession.send', clientOperationId, sessionId)
    const result = rig.host.send(QUEUED_RIG_CALLER, {
      envelope: { ...sent, expectedRuntimeFence: fence },
      ...fields,
      body,
      userSend: true
    })
    return { id: clientOperationId, result }
  }

  const sendSlack = (text: string, deliveryId: string, sessionId = HOST_TEST_SESSION) =>
    sendMessage(
      text,
      {
        connectorDelivery: { account: ACCOUNT, conversation: SLACK, deliveryId }
      },
      sessionId
    )

  const sendContinuation = (
    text: string,
    connectorClaim: AgentJournalConnectorClaim,
    sessionId = HOST_TEST_SESSION
  ) => sendMessage(text, { connectorClaim }, sessionId)

  const request = async (method: string, index = 0, target?: AcpScriptedAgent) => {
    const resolved = target ?? options.sharedPool?.agent ?? agents[0]
    if (!resolved) {
      throw new Error('Expected an ACP agent instance')
    }
    const frames = () => resolved.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() =>
      expect(frames(), JSON.stringify(resolved.frames)).toHaveLength(index + 1)
    )
    return frames()[index]!
  }

  const turns = async (sessionId = HOST_TEST_SESSION): Promise<AgentJournalTurnLifecycle[]> => {
    const history = await rig.host.history({ sessionId, direction: 'tail' })
    if (!history.ok) {
      throw new Error('history refused')
    }
    return history.page.items.flatMap((item) => {
      const turn = readAgentJournalTurn(item.body)
      return turn ? [turn] : []
    })
  }

  const startRecovery = (continuationsSettled?: Promise<unknown>) => {
    const journal = () => rig.store.connectorReplies()
    const fill = conversationReplyFill(journal, () => {})
    const recovery = new ConnectorReplyRecovery({
      journal,
      chat: () => rig.host,
      hasSession: (sessionId) => rig.store.getConversation(sessionId) != null,
      isBot: () => false,
      agentOf: () => provider,
      fillTurn: fill,
      filled: () => {},
      ...(continuationsSettled ? { continuationsSettled } : {})
    })
    disposals.push(async () => recovery.dispose())
    return { recovery, fill }
  }

  const replyRows = () => rig.store.connectorReplies().read()

  return {
    rig,
    adapter,
    agents,
    sendMessage,
    sendSlack,
    sendContinuation,
    request,
    turns,
    startRecovery,
    replyRows
  }
}

function createSharedServerPool(): {
  pool: AcpSharedServerPool
  agent: AcpScriptedAgent
  closedIds: string[]
  cancelledIds: string[]
  closeEvents: string[]
  spawnCount: () => number
} {
  const agent = new AcpScriptedAgent()
  const closedIds: string[] = []
  const cancelledIds: string[] = []
  const closeEvents: string[] = []
  let nextSession = 0
  let spawns = 0
  const pendingBySession = new Map<string, Parameters<AcpScriptedAgent['reply']>[0]>()

  agent.on('initialize', (req) =>
    agent.reply(req, {
      protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {}, close: {} } }
    })
  )
  const sharedModels = {
    currentModelId: 'gemini-4-neon-high',
    availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }]
  }
  agent.on('session/new', (req) =>
    agent.reply(req, {
      sessionId: `shared-session-${++nextSession}`,
      models: sharedModels,
      configOptions: modeConfigOptions()
    })
  )
  agent.on('session/resume', (req) => {
    const sessionId = readParamString(req.params, 'sessionId') ?? 'shared-session-1'
    agent.reply(req, { sessionId, models: sharedModels, configOptions: modeConfigOptions() })
  })
  agent.on('session/set_config_option', (req) => {
    const value = readParamString(req.params, 'value') ?? 'default'
    agent.reply(req, { configOptions: modeConfigOptions(value) })
  })
  agent.on(PROMPT, (req) => {
    const sessionId = readParamString(req.params, 'sessionId') ?? ''
    pendingBySession.set(sessionId, req)
  })
  agent.on(CANCEL, (req) => {
    const sessionId = readParamString(req.params, 'sessionId') ?? ''
    cancelledIds.push(sessionId)
    closeEvents.push(`cancel:${sessionId}`)
    const pending = pendingBySession.get(sessionId)
    if (pending) {
      pendingBySession.delete(sessionId)
      agent.reply(pending, { stopReason: 'cancelled' })
    }
  })
  agent.on('session/close', (req) => {
    const sessionId = readParamString(req.params, 'sessionId') ?? ''
    closedIds.push(sessionId)
    closeEvents.push(`close:${sessionId}`)
    agent.reply(req, {})
  })

  const pool = new AcpSharedServerPool({
    spawnProcess: () => {
      spawns += 1
      const child = Object.assign(new EventEmitter(), {
        pid: 42_001,
        stdout: agent.stdout,
        stdin: agent.stdin,
        stderr: new PassThrough()
      })
      const exitListeners = new Set<(exit: ProviderProcessExit) => void>()
      let rootVerdict: 'live' | 'exited' = 'live'
      let exitStatus: ProviderProcessExit | null = null
      const process: AcpSharedServerProcess = {
        child,
        get rootVerdict() {
          return rootVerdict
        },
        spawnAbsence: null,
        get lastCloseResult() {
          return rootVerdict === 'exited'
            ? { root: 'exited' as const, tree: 'exited' as const }
            : null
        },
        get exitStatus() {
          return exitStatus
        },
        stderrTail: () => '',
        onExit: (listener) => {
          if (exitStatus) {
            listener(exitStatus)
            return
          }
          exitListeners.add(listener)
        },
        close: async () => {
          if (rootVerdict !== 'exited') {
            rootVerdict = 'exited'
            exitStatus = { code: 0, signal: null, processless: false }
            agent.close()
            for (const listener of exitListeners) {
              listener(exitStatus)
            }
          }
          return { root: 'exited', tree: 'exited' }
        }
      }
      return process
    }
  })
  disposals.push(() =>
    runAllCleanups([() => pool.closeAll(), () => agent.close()], 'Shared server disposal failed')
  )
  return { pool, agent, closedIds, cancelledIds, closeEvents, spawnCount: () => spawns }
}

describe('ACP close wind-down vs person Stop turn verdicts', () => {
  it('records interruption on update quit, omits Stopped on boot, and delivers the resumed answer', async () => {
    const chat = await openChat({ recoveryCapsule: true })
    const sent = chat.sendSlack('Please summarize the outage.', 'd-update')
    expect(await sent.result).toMatchObject({ ok: true })
    await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([
        { userItemId: agentJournalSubmissionKey(sent.id), state: 'running' }
      ])
    })

    await chat.rig.host.flushAllStreamedEvents({ trigger: 'update' })
    await chat.request(CANCEL)
    expect(
      chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.deathEvidence?.evictedIdle
    ).toBeUndefined()

    // Reopen host against the same persisted SQLite journal, simulating launch after update.
    chat.rig.crashRestartHostProcess()
    const historyAfterUpdate = await chat.rig.host.history({
      sessionId: HOST_TEST_SESSION,
      direction: 'tail'
    })
    expect(historyAfterUpdate.ok).toBe(true)
    const itemsAfterUpdate = historyAfterUpdate.ok ? historyAfterUpdate.page.items : []
    const [cutTurn] = await chat.turns()
    expect(cutTurn).toMatchObject({
      userItemId: agentJournalSubmissionKey(sent.id),
      state: 'interrupted'
    })
    expect(cutTurn!.outcome).toBeUndefined()
    expect(verdictOf(cutTurn!)).toBe('interruption')
    expect(
      itemsAfterUpdate.some(
        (item) => item.body.kind === 'status' && item.body.orcaStop?.cause === 'update'
      )
    ).toBe(true)
    expect(await chat.rig.restartOffers()).toMatchObject([
      { sessionId: HOST_TEST_SESSION, work: { kind: 'turn', id: cutTurn!.turnId } }
    ])

    const launch = Promise.withResolvers<void>()
    const { recovery } = chat.startRecovery(launch.promise)
    await recovery.boot()
    // Boot must defer while continuations are pending instead of posting "Stopped on <host>."
    const deferredRows = await chat.replyRows()
    expect(deferredRows).toMatchObject([{ deliveryId: 'd-update' }])
    expect(deferredRows[0]!.fill).toBeUndefined()

    const claim = await recovery.claimFor(HOST_TEST_SESSION, {
      turnId: cutTurn!.turnId,
      kind: 'restart'
    })
    expect(claim?.origin.map((stamp) => stamp.deliveryId)).toEqual(['d-update'])

    const resumed = chat.sendContinuation('Continue.', claim!)
    expect(await resumed.result).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(chat.agents).toHaveLength(2))
    const resumedAgent = chat.agents[1]!
    const resumedPrompt = await chat.request(PROMPT, 0, resumedAgent)
    resumedAgent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Outage summary ready.' }
      }
    })
    resumedAgent.reply(resumedPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([
        { state: 'interrupted' },
        {
          userItemId: agentJournalSubmissionKey(resumed.id),
          state: 'completed',
          outcome: 'success'
        }
      ])
    })

    // Drive production reply recovery so it reads the persisted continuation turn and answer from SQLite.
    launch.resolve()
    await recovery.boot()
    expect(await chat.replyRows()).toMatchObject([
      {
        deliveryId: 'd-update',
        fill: { outcome: 'answered', prose: 'Outage summary ready.', answerDeliveryId: 'd-update' }
      }
    ])
  })

  it('still records cancellation and Stopped for a normal user Stop', async () => {
    const chat = await openChat()
    const sent = chat.sendSlack('Run the build.', 'd-stop')
    expect(await sent.result).toMatchObject({ ok: true })
    await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    expect(await chat.rig.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'interrupted', outcome: 'cancellation' }])
    })
    const [turn] = await chat.turns()
    expect(turn!.steered).toBeUndefined()
    expect(replyOutcomeOf(turn!)).toEqual({ outcome: 'cancelled' })
    expect(outcomeSentence('cancelled', HOST_NAME)).toBe(`Stopped on ${HOST_NAME}.`)

    const { recovery } = chat.startRecovery()
    await recovery.boot()
    expect(await chat.replyRows()).toMatchObject([
      { deliveryId: 'd-stop', fill: { outcome: 'cancelled' } }
    ])
  })

  it('keeps Stopped when a user presses Stop just before an update quit', async () => {
    const chat = await openChat({ autoCancel: false, recoveryCapsule: true })
    const sent = chat.sendSlack('Deploy now.', 'd-stop-before-quit')
    expect(await sent.result).toMatchObject({ ok: true })
    const promptReq = await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    const stopPromise = chat.rig.stop()
    await chat.request(CANCEL)
    const quitPromise = chat.rig.host.flushAllStreamedEvents({ trigger: 'update' })
    chat.agents[0]!.reply(promptReq, { stopReason: 'cancelled' })
    await Promise.all([stopPromise, quitPromise])

    chat.rig.crashRestartHostProcess()
    const [turn] = await chat.turns()
    expect(turn).toMatchObject({ state: 'interrupted', outcome: 'cancellation' })
    expect(replyOutcomeOf(turn!)).toEqual({ outcome: 'cancelled' })

    const launch = Promise.withResolvers<void>()
    const { recovery } = chat.startRecovery(launch.promise)
    await recovery.boot()
    expect(await chat.replyRows()).toMatchObject([
      { deliveryId: 'd-stop-before-quit', fill: { outcome: 'cancelled' } }
    ])
    launch.resolve()
  })

  it('still records cancellation and Stopped when a user closes the chat mid-turn', async () => {
    const chat = await openChat()
    const sent = chat.sendSlack('Investigate latency.', 'd-user-close')
    expect(await sent.result).toMatchObject({ ok: true })
    await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    await chat.rig.host.close(HOST_TEST_SESSION, 'user-close')
    const [turn] = await chat.turns()
    expect(turn).toMatchObject({ state: 'interrupted', outcome: 'cancellation' })
    expect(replyOutcomeOf(turn!)).toEqual({ outcome: 'cancelled' })

    const { recovery } = chat.startRecovery()
    await recovery.boot()
    expect(await chat.replyRows()).toMatchObject([
      { deliveryId: 'd-user-close', fill: { outcome: 'cancelled' } }
    ])
  })

  it('keeps ACP cancel-steer steered with no Stopped line', async () => {
    const chat = await openChat({ provider: 'cursor' })
    const first = chat.sendSlack('First task.', 'd-steer-1')
    expect(await first.result).toMatchObject({ ok: true })
    await chat.request(PROMPT, 0)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    const second = chat.sendSlack('Actually do this instead.', 'd-steer-2')
    expect(await second.result).toMatchObject({ ok: true })
    await chat.request(CANCEL)
    const secondPrompt = await chat.request(PROMPT, 1)
    chat.agents[0]!.reply(secondPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([
        { state: 'interrupted', outcome: 'cancellation', steered: true },
        { state: 'completed', outcome: 'success' }
      ])
    })
    const [steeredTurn] = await chat.turns()
    expect(replyOutcomeOf(steeredTurn!)).toEqual({ outcome: 'unattributed' })
  })

  it('keeps a mid-turn permission-mode switch cancellation unchanged', async () => {
    const chat = await openChat()
    const sent = chat.sendMessage('Edit the config.')
    expect(await sent.result).toMatchObject({ ok: true })
    await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    expect(
      await chat.adapter.settlePermissionTransition({
        sessionId: HOST_TEST_SESSION,
        fence: 1,
        mode: 'full-access'
      })
    ).toBe(true)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'interrupted', outcome: 'cancellation' }])
    })
    const [turn] = await chat.turns()
    expect(turn!.steered).toBeUndefined()
  })

  it('still sends session/cancel before session/close on Antigravity shared-server teardown while recording interruption', async () => {
    const shared = createSharedServerPool()
    const chat = await openChat({
      sharedPool: { pool: shared.pool, agent: shared.agent }
    })
    const siblingSession = 'session-sibling'
    expect(
      await chat.rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId: siblingSession,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          provider: 'antigravity',
          agent: 'antigravity',
          providerHandle: undefined,
          accountHome: { variable: 'GEMINI_HOME', path: join(tmpdir(), 'agent-account') }
        })
      )
    ).toMatchObject({ ok: true })

    const first = chat.sendSlack('Long running work.', 'd-shared')
    expect(await first.result).toMatchObject({ ok: true })
    await chat.request(PROMPT, 0)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    // Start sibling chat on the same shared server and complete a turn so it stays live.
    const siblingSend = chat.sendMessage('Ping sibling.', {}, siblingSession)
    expect(await siblingSend.result).toMatchObject({ ok: true })
    const siblingPrompt = await chat.request(PROMPT, 1)
    shared.agent.reply(siblingPrompt, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.turns(siblingSession)).toMatchObject([
        { state: 'completed', outcome: 'success' }
      ])
    })

    // Evict the first chat (non-person close) while sibling stays alive on the shared server.
    expect(shared.spawnCount()).toBe(1)
    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    expect(shared.closeEvents, JSON.stringify(shared.agent.frames)).toEqual([
      'cancel:shared-session-1',
      'close:shared-session-1'
    ])
    const [cutTurn] = await chat.turns()
    expect(cutTurn).toMatchObject({ state: 'interrupted' })
    expect(cutTurn!.outcome).toBeUndefined()
    expect(verdictOf(cutTurn!)).toBe('interruption')

    // Sibling chat remains usable on the same shared server.
    const siblingFollowUp = chat.sendMessage('Still alive?', {}, siblingSession)
    expect(await siblingFollowUp.result).toMatchObject({ ok: true })
    const siblingPrompt2 = await chat.request(PROMPT, 2)
    shared.agent.reply(siblingPrompt2, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.turns(siblingSession)).toMatchObject([
        { state: 'completed', outcome: 'success' },
        { state: 'completed', outcome: 'success' }
      ])
    })
  })

  it('reads historical journal turns already recorded with outcome cancellation without regression', async () => {
    const chat = await openChat()
    const sent = chat.sendSlack('Legacy stopped turn.', 'd-legacy')
    expect(await sent.result).toMatchObject({ ok: true })
    await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    // Simulate a pre-fix turn row already persisted as interrupted + cancellation.
    expect(await chat.rig.stop()).toMatchObject({ ok: true, value: { cancelled: true } })
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'interrupted', outcome: 'cancellation' }])
    })

    chat.rig.crashRestartHostProcess()
    const [storedTurn] = await chat.turns()
    expect(storedTurn).toMatchObject({ state: 'interrupted', outcome: 'cancellation' })
    expect(verdictOf(storedTurn!)).toBe('cancellation')
    expect(replyOutcomeOf(storedTurn!)).toEqual({ outcome: 'cancelled' })

    const { recovery } = chat.startRecovery()
    await recovery.boot()
    expect(await chat.replyRows()).toMatchObject([
      { deliveryId: 'd-legacy', fill: { outcome: 'cancelled' } }
    ])
  })

  it("does not stamp evictedIdle when host.close(id, 'evict') interrupts an active Antigravity turn", async () => {
    const chat = await openChat()
    const sent = chat.sendMessage('Check repository status.')
    expect(await sent.result).toMatchObject({ ok: true })
    await chat.request(PROMPT)
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'running' }])
    })

    const agent = chat.agents[0]!
    for (const [toolCallId, title] of [
      ['call-1', 'Run git status'],
      ['call-2', 'Read build log']
    ] as const) {
      agent.notify('session/update', {
        sessionId: SESSION,
        update: { sessionUpdate: 'tool_call', toolCallId, title, status: 'pending' }
      })
      agent.notify('session/update', {
        sessionId: SESSION,
        update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' }
      })
    }

    await chat.rig.host.close(HOST_TEST_SESSION, 'evict')
    await chat.request(CANCEL)

    const [cutTurn] = await chat.turns()
    expect(cutTurn).toMatchObject({ state: 'interrupted' })
    expect(cutTurn!.outcome).toBeUndefined()
    expect(verdictOf(cutTurn!)).toBe('interruption')
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.deathEvidence).toMatchObject({
      kind: 'exit-observed'
    })
    expect(
      chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.deathEvidence?.evictedIdle
    ).toBeUndefined()
  })

  it('still stamps evictedIdle when releaseIdleSession stops an idle Antigravity session', async () => {
    const chat = await openChat()
    const sent = chat.sendMessage('Summarize the diff.')
    expect(await sent.result).toMatchObject({ ok: true })
    const promptReq = await chat.request(PROMPT)
    chat.agents[0]!.reply(promptReq, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.turns()).toMatchObject([{ state: 'completed', outcome: 'success' }])
    })

    await chat.rig.host.releaseIdleSession(HOST_TEST_SESSION, true)
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.claimStatus).toBe('released')
    expect(chat.rig.store.getRecord(HOST_TEST_SESSION)?.lease.deathEvidence?.evictedIdle).toBe(true)
  })
})
