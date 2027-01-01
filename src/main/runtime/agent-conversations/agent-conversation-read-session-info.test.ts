import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalTurnLifecycleState
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import type { RpcResponse } from '../rpc/core'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

const ADDRESS = `orca_session_id:${CHAT}`
const harness = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  harness.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function setupChat(options?: {
  reportsModel?: string
  reportsEffort?: string
  restartable?: true
}) {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-read-session-'))
  const current = await createQueuedMessageTestRig({
    sessionId: CHAT,
    ...(options?.restartable ? { restartable: true } : {}),
    ...(options?.reportsModel ? { reportsModel: options.reportsModel } : {}),
    ...(options?.reportsEffort ? { reportsEffort: options.reportsEffort } : {})
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = harness.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.parts.bots.records, 'list').mockReturnValue([])
  vi.spyOn(state.runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(
    undefined
  )
  let dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const agentRead = async (): Promise<unknown> => {
    const response: RpcResponse = await dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: 'agent.read',
      params: { id: ADDRESS, limit: 10 }
    })
    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`)
    }
    return response.result
  }
  const restart = async (): Promise<void> => {
    await current.host.flushAllStreamedEvents()
    current.crashRestartHostProcess()
    setStructuredAgentSessionHost(current.host)
    harness.reopenDatabase()
    dispatcher = new RpcDispatcher({ runtime: state.runtime, methods: AGENT_CONVERSATION_METHODS })
  }
  return { rig: current, agentRead, restart }
}

async function writeTurnWithUsage(
  current: QueuedMessageTestRig,
  clientMessageId: string,
  turnId: string,
  state: AgentJournalTurnLifecycleState,
  contextUsage?: AgentSessionContextUsage
): Promise<void> {
  current.providerEvents().appendLifecycleBatch!(
    `${turnId}:${state}:${contextUsage?.used?.capturedAt ?? 0}`,
    [
      {
        kind: 'item',
        identity: { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 },
        body: {
          kind: 'turn',
          turnId,
          userItemId: agentJournalSubmissionKey(clientMessageId),
          state,
          startedAt: HOST_TEST_NOW,
          ...(state === 'running' ? {} : { completedAt: HOST_TEST_NOW + 1, outcome: 'success' }),
          ...(contextUsage ? { contextUsage } : {})
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
}

describe('agent.read session info and host.reads.sessionInfoSnapshot', () => {
  it('returns null fields when a chat has never reported usage or model without starting it', async () => {
    const { rig: current, agentRead } = await setupChat()
    await current.host.close(CHAT, 'evict')
    const startsWhileClosed = current.starts.mock.calls.length

    expect(current.host.reads.sessionInfoSnapshot(CHAT)).toEqual({
      modelId: null,
      reasoningEffort: null,
      contextUsage: null
    })
    expect(await agentRead()).toMatchObject({
      session: {
        modelId: null,
        reasoningEffort: null,
        contextUsage: null
      }
    })
    expect(current.starts).toHaveBeenCalledTimes(startsWhileClosed)
  })

  it('exposes agent-picked default model/effort, reported context usage, and live updates across reads and switches', async () => {
    const { rig: current, agentRead } = await setupChat({
      reportsModel: 'devpilot-max/deepseek-v4-1-flash',
      reportsEffort: 'max'
    })
    // Record has no saved launch options, proving the effective pick comes from the running agent.
    expect(current.store.getConversation(CHAT)?.options).toBeUndefined()

    const sendId = await current.workingSend()
    await current.settleAccepted(sendId, 'turn-1')
    const reported: AgentSessionContextUsage = {
      window: { tokens: 1_000_000, capturedAt: 1798598876963 },
      used: {
        kind: 'report',
        model: 'devpilot-max/deepseek-v4-1-flash',
        usedTokens: 262_900,
        windowTokens: 1_000_000,
        percentage: 26.29,
        categories: [],
        capturedAt: 1798598876963
      }
    }
    await writeTurnWithUsage(current, sendId, 'turn-1', 'running', reported)

    const expectedSession = {
      modelId: 'devpilot-max/deepseek-v4-1-flash',
      reasoningEffort: 'max',
      contextUsage: {
        usedTokens: 262_900,
        capacityTokens: 1_000_000,
        percentage: 26.3,
        basis: 'reported',
        capturedAt: 1798598876963
      }
    }
    const startsMidTurn = current.starts.mock.calls.length
    expect(current.host.reads.sessionInfoSnapshot(CHAT)).toEqual(expectedSession)
    expect(await agentRead()).toMatchObject({ session: expectedSession })

    // Mid-turn live ephemeral estimate overrides older persisted report when capturedAt is newer.
    current.providerEvents().setContextUsage?.({
      window: { tokens: 1_000_000, capturedAt: 1798598879000 },
      used: {
        kind: 'estimate',
        usage: {
          inputTokens: 300_000,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: 0,
          outputTokens: 1_500
        },
        capturedAt: 1798598879000
      }
    })
    await current.host.flushStreamedEvents(CHAT)
    const estimatedExpected = {
      modelId: 'devpilot-max/deepseek-v4-1-flash',
      reasoningEffort: 'max',
      contextUsage: {
        usedTokens: 300_000,
        capacityTokens: 1_000_000,
        percentage: 30,
        basis: 'estimated',
        capturedAt: 1798598879000
      }
    }
    expect(current.host.reads.sessionInfoSnapshot(CHAT)).toEqual(estimatedExpected)
    expect(await agentRead()).toMatchObject({ session: estimatedExpected })

    // Live model switch updates effective modelId and reasoningEffort.
    const record = current.store.getRecord(CHAT)
    if (!record) {
      throw new Error('missing session record')
    }
    await current.host.handleAdapterEvent({
      type: 'options-reported',
      sessionId: CHAT,
      fence: record.lease.runtimeFence,
      acquisitionGeneration: 'generation-1',
      reportedOptions: { model: 'claude-opus-4-6', effort: 'high' }
    })
    expect(current.host.reads.sessionInfoSnapshot(CHAT)?.modelId).toBe('claude-opus-4-6')
    expect(current.host.reads.sessionInfoSnapshot(CHAT)?.reasoningEffort).toBe('high')
    expect(await agentRead()).toMatchObject({
      session: { modelId: 'claude-opus-4-6', reasoningEffort: 'high' }
    })
    expect(current.starts).toHaveBeenCalledTimes(startsMidTurn)
  })

  it('preserves percentage-only usage and stays strictly read-only when blocked or after restart', async () => {
    const {
      rig: current,
      agentRead,
      restart
    } = await setupChat({
      reportsModel: 'kiro-v3',
      reportsEffort: 'medium',
      restartable: true
    })

    const sendId = await current.workingSend()
    await current.settleAccepted(sendId, 'turn-1')
    await writeTurnWithUsage(current, sendId, 'turn-1', 'running', {
      used: { kind: 'percentage', percentage: 37, capturedAt: 1798598880000 }
    })
    // Blocked on a pending approval prompt.
    current.providerEvents().appendItem(
      { provider: 'codex', threadId: HOST_TEST_THREAD, turnId: 'turn-1', ordinal: 1 },
      {
        kind: 'approval',
        title: 'Run command?',
        detail: null,
        options: [{ id: 'yes', label: 'Allow' }],
        resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
      },
      {
        turnScope: {
          kind: 'turn',
          turnItemId: agentJournalItemKey({
            provider: 'codex',
            threadId: HOST_TEST_THREAD,
            turnId: 'turn-1',
            ordinal: 0
          })
        }
      }
    )
    await current.host.flushStreamedEvents(CHAT)

    const percentageExpected = {
      usedTokens: null,
      capacityTokens: null,
      percentage: 37,
      basis: 'percentage-only',
      capturedAt: 1798598880000
    }
    expect(current.host.reads.sessionInfoSnapshot(CHAT)?.contextUsage).toEqual(percentageExpected)
    expect(await agentRead()).toMatchObject({ session: { contextUsage: percentageExpected } })

    // Complete turn with durable options recorded and restart Orca: reading after restart must never spawn a provider process.
    await writeTurnWithUsage(current, sendId, 'turn-1', 'completed', {
      used: { kind: 'percentage', percentage: 41, capturedAt: 1798598885000 }
    })
    const beforeRestartRecord = current.store.getRecord(CHAT)
    if (!beforeRestartRecord) {
      throw new Error('missing session record before restart')
    }
    await current.store.replaceSessionOptions({
      sessionId: CHAT,
      fence: beforeRestartRecord.lease.runtimeFence,
      expectedOptions: beforeRestartRecord.options,
      options: { model: 'kiro-v3', effort: 'medium' },
      now: HOST_TEST_NOW + 10
    })
    const startsBeforeRestart = current.starts.mock.calls.length

    await restart()
    expect(current.starts).toHaveBeenCalledTimes(startsBeforeRestart)

    // Wait for async restart seeding only (never calling agentRead first) and verify sessionInfoSnapshot works immediately.
    await current.host.reads.whenPersistedContextUsageReady()
    expect(current.host.reads.sessionInfoSnapshot(CHAT)).toEqual({
      modelId: 'kiro-v3',
      reasoningEffort: 'medium',
      contextUsage: {
        usedTokens: null,
        capacityTokens: null,
        percentage: 41,
        basis: 'percentage-only',
        capturedAt: 1798598885000
      }
    })
    expect(current.starts).toHaveBeenCalledTimes(startsBeforeRestart)

    expect(await agentRead()).toMatchObject({
      session: {
        modelId: 'kiro-v3',
        reasoningEffort: 'medium',
        contextUsage: {
          usedTokens: null,
          capacityTokens: null,
          percentage: 41,
          basis: 'percentage-only',
          capturedAt: 1798598885000
        }
      }
    })
    expect(current.starts).toHaveBeenCalledTimes(startsBeforeRestart)
  })

  it('updates live Codex chat model and effort when changed between turns without canSetOptionWhileIdle', async () => {
    const { rig: current, agentRead } = await setupChat({
      reportsModel: 'gpt-5-codex',
      reportsEffort: 'medium'
    })

    // First turn establishes startup model and effort.
    const firstSend = await current.workingSend()
    await current.settleAccepted(firstSend, 'turn-1')
    await writeTurnWithUsage(current, firstSend, 'turn-1', 'completed')
    expect(current.host.reads.sessionInfoSnapshot(CHAT)).toMatchObject({
      modelId: 'gpt-5-codex',
      reasoningEffort: 'medium'
    })

    // User switches model and effort on the session record between turns (Codex does not support idle setOption).
    const record = current.store.getRecord(CHAT)
    if (!record) {
      throw new Error('missing session record')
    }
    await current.store.replaceSessionOptions({
      sessionId: CHAT,
      fence: record.lease.runtimeFence,
      expectedOptions: record.options,
      options: { model: 'gpt-5.3-codex', effort: 'high' },
      now: HOST_TEST_NOW + 20
    })

    // Next turn runs on the same live child with the updated model and effort.
    const secondSend = await current.workingSend({
      carried: { model: 'gpt-5.3-codex', effort: 'high' }
    })
    await current.settleAccepted(secondSend, 'turn-2')
    await writeTurnWithUsage(current, secondSend, 'turn-2', 'running')

    expect(current.host.reads.sessionInfoSnapshot(CHAT)).toMatchObject({
      modelId: 'gpt-5.3-codex',
      reasoningEffort: 'high'
    })
    expect(await agentRead()).toMatchObject({
      session: {
        modelId: 'gpt-5.3-codex',
        reasoningEffort: 'high'
      }
    })
  })
})
