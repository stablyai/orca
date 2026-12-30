import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { OWNER_ACTS_FOR } from '#shared/bots/access/bot-acts-for'
import type { BotAskResult } from '#shared/bots/bot-ask-result'
import type { Bot } from '#shared/bot-types'
import * as botChatSession from '../../../bots/chats/bot-chat-session'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { isBotHandoverSuppressed } from '../../../bots/runs/bot-side-chat-handover'
import * as orcaChatDelete from '../../../native-chat/chat-deletion/orca-chat-delete'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_THREAD } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readTestHostJournal } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import {
  CHAT,
  writeTurn
} from '../../agent-conversations/agent-conversation-send-wait-turns.test-fixture'
import type { RpcResponse } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { BOT_METHODS } from './bots'
import { createOrchestrationRpcHarness } from './orchestration/rpc-test-harness'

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
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function unwrap<T>(response: RpcResponse): T {
  if (!response.ok) {
    throw new Error(`${response.error.code}: ${response.error.message}`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests validate callers know the dispatched RPC result shape.
  return response.result as T
}

async function setupAskHarness(options?: { bot?: Bot }) {
  directory = mkdtempSync(join(tmpdir(), 'orca-bots-ask-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT, reportsModel: 'gpt-5.4' })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const bot =
    options?.bot ??
    makeTestBot({
      id: 'bot-scout',
      name: 'Scout',
      agent: 'codex',
      folderWorkspaceId: 'home-scout',
      chatSessionId: 'home-chat-session',
      launch: { model: 'gpt-5.4' }
    })
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'enabled').mockReturnValue(true)
  vi.spyOn(state.runtime.bots, 'assertEnabled').mockReturnValue(undefined)
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([bot])
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const startSpy = vi.spyOn(botChatSession, 'startBotSession').mockResolvedValue(CHAT)
  const handoverSuppressedDuringDelete: boolean[] = []
  const deleteSpy = vi.spyOn(orcaChatDelete, 'deleteOrcaChat').mockImplementation(async () => {
    handoverSuppressedDuringDelete.push(isBotHandoverSuppressed(bot.id))
    return { outcome: 'deleted' }
  })
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: BOT_METHODS
  })
  const ask = (params: Record<string, unknown>, options?: { signal?: AbortSignal }) =>
    dispatcher.dispatch(
      {
        id: 'rpc-ask-1',
        authToken: 'test-token',
        method: 'bots.ask',
        params
      },
      options
    )
  return {
    bot,
    rig: current,
    runtime: state.runtime,
    startSpy,
    deleteSpy,
    handoverSuppressedDuringDelete,
    ask
  }
}

async function finishTurnWithReply(
  current: QueuedMessageTestRig,
  clientMessageId: string,
  turnId: string,
  replyText: string
) {
  await current.settleAccepted(clientMessageId, turnId)
  await writeTurn(current, clientMessageId, turnId, 'running')
  current.providerEvents().appendLifecycleBatch?.(
    `${turnId}:reply`,
    [
      {
        kind: 'item',
        identity: { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 1 },
        body: {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: replyText }]
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
  await writeTurn(current, clientMessageId, turnId, 'completed', 'success')
}

async function waitForSubmittedMessageId(current: QueuedMessageTestRig): Promise<string> {
  let submittedId = ''
  await eventually(async () => {
    const { submissions } = await readTestHostJournal(current.host, CHAT)
    expect(submissions).toHaveLength(1)
    submittedId = submissions[0].clientMessageId
  })
  return submittedId
}

describe('bots.ask', () => {
  it('runs an isolated background turn without touching Home Chat and returns reply, provider, and model', async () => {
    const { rig: current, startSpy, deleteSpy, ask } = await setupAskHarness()
    const pendingAsk = ask({
      bot: 'Scout',
      prompt: 'List the open items',
      timeoutMs: 5_000
    })
    const clientMessageId = await waitForSubmittedMessageId(current)
    await finishTurnWithReply(current, clientMessageId, 'turn-1', 'Here are the open items.')

    const result = unwrap<BotAskResult>(await pendingAsk)
    expect(result).toEqual({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: false,
      sessionId: CHAT,
      status: 'done',
      outcome: 'success',
      reply: 'Here are the open items.',
      provider: 'codex',
      model: 'gpt-5.4'
    })
    expect(startSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'bot-scout' }),
      expect.objectContaining({
        sessionId: expect.any(String),
        background: true,
        actsFor: { actsFor: [...OWNER_ACTS_FOR] },
        refuseDuringShutdown: true
      })
    )
    expect(deleteSpy).not.toHaveBeenCalled()
    expect((await readTestHostJournal(current.host, CHAT)).submissions).toHaveLength(1)
  })

  it('cleans up disposable sessions with session-scoped skipBotHandover when ephemeral is true', async () => {
    const {
      rig: current,
      runtime,
      deleteSpy,
      handoverSuppressedDuringDelete,
      ask
    } = await setupAskHarness()
    const pendingAsk = ask({
      bot: 'Scout',
      prompt: 'Run a quick check',
      ephemeral: true,
      timeoutMs: 5_000
    })
    const clientMessageId = await waitForSubmittedMessageId(current)
    await finishTurnWithReply(current, clientMessageId, 'turn-2', 'Quick check passed.')

    const result = unwrap<BotAskResult>(await pendingAsk)
    expect(result).toEqual({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: true,
      sessionId: null,
      status: 'done',
      outcome: 'success',
      reply: 'Quick check passed.',
      provider: 'codex',
      model: 'gpt-5.4',
      cleanedUp: true
    })
    expect(deleteSpy).toHaveBeenCalledWith(runtime, CHAT, { skipBotHandover: true })
    expect(handoverSuppressedDuringDelete).toEqual([false])
  })

  it('returns timed_out and still cleans up ephemeral sessions when the timeout expires', async () => {
    const { rig: current, deleteSpy, ask } = await setupAskHarness()
    const result = unwrap<BotAskResult>(
      await ask({
        bot: 'Scout',
        prompt: 'Take too long',
        ephemeral: true,
        timeoutMs: 80
      })
    )

    expect((await readTestHostJournal(current.host, CHAT)).submissions).toHaveLength(1)
    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: true,
      sessionId: null,
      status: 'timed_out',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4',
      cleanedUp: true
    })
    expect(result.error).toContain('Timed out')
    expect(deleteSpy).toHaveBeenCalledTimes(1)
  })

  it('cleans up pre-allocated ephemeral sessionId if startBotSession throws mid-startup', async () => {
    const { runtime, startSpy, deleteSpy, ask } = await setupAskHarness()
    let allocatedId: string | undefined
    startSpy.mockImplementation(async (_runtime, _bot, input) => {
      allocatedId = input.sessionId
      throw new Error('host shutting down')
    })

    const response = await ask({
      bot: 'Scout',
      prompt: 'Start during shutdown',
      ephemeral: true
    })

    expect(response).toMatchObject({
      ok: false,
      error: {
        code: 'runtime_error',
        message: 'host shutting down'
      }
    })

    expect(allocatedId).toEqual(expect.any(String))
    expect(deleteSpy).toHaveBeenCalledWith(runtime, allocatedId, { skipBotHandover: true })
  })

  it('reports an error when the final reply was replaced by an oversized shortened marker', async () => {
    const { rig: current, ask } = await setupAskHarness()
    vi.spyOn(current.host.reads, 'agentReadPage').mockResolvedValue({
      limited: true,
      entries: [
        { kind: 'message', role: 'assistant', text: 'Earlier reply' },
        {
          kind: 'message',
          role: 'system',
          text: '[History item exceeded 512 KB and was omitted]',
          shortened: true
        }
      ]
    })

    const pendingAsk = ask({
      bot: 'Scout',
      prompt: 'Produce huge reply',
      timeoutMs: 5_000
    })
    const clientMessageId = await waitForSubmittedMessageId(current)
    await finishTurnWithReply(current, clientMessageId, 'turn-3', 'Large reply')

    const result = unwrap<BotAskResult>(await pendingAsk)
    expect(result).toMatchObject({
      status: 'error',
      outcome: null,
      reply: null,
      error: '[History item exceeded 512 KB and was omitted]'
    })
  })

  it('keeps cleanedUp=false and retains sessionId without retrying after failed cleanup', async () => {
    const { rig: current, deleteSpy, ask } = await setupAskHarness()
    deleteSpy.mockResolvedValue({ outcome: 'refused', reason: 'unavailable' })

    const pendingAsk = ask({
      bot: 'Scout',
      prompt: 'Check failed cleanup',
      ephemeral: true,
      timeoutMs: 5_000
    })
    const clientMessageId = await waitForSubmittedMessageId(current)
    await finishTurnWithReply(current, clientMessageId, 'turn-4', 'Done')

    const result = unwrap<BotAskResult>(await pendingAsk)
    expect(result).toMatchObject({
      ephemeral: true,
      sessionId: CHAT,
      cleanedUp: false,
      status: 'done',
      outcome: 'success',
      reply: 'Done'
    })
    expect(deleteSpy).toHaveBeenCalledTimes(1)
  })

  it('classifies bots.ask as a wait long-poll for local disconnect cancellation', async () => {
    const { classifyRuntimeLongPoll } = await import('../server/runtime-rpc-long-poll')
    expect(
      classifyRuntimeLongPoll({
        id: 'req-1',
        authToken: 'tok',
        method: 'bots.ask',
        params: { prompt: 'hi' }
      })
    ).toBe('wait')
  })

  it('fails with invalid_argument for an unknown bot name', async () => {
    const { startSpy, ask } = await setupAskHarness()
    const response = await ask({
      bot: 'MissingBot',
      prompt: 'Hello'
    })

    expect(response.ok).toBe(false)
    if (!response.ok) {
      expect(response.error.code).toBe('invalid_argument')
    }
    expect(startSpy).not.toHaveBeenCalled()
  })

  it('does not dispatch the prompt and cleans up ephemeral session when aborted during startBotSession', async () => {
    const { rig: current, runtime, startSpy, deleteSpy, ask } = await setupAskHarness()
    const controller = new AbortController()
    startSpy.mockImplementation(async () => {
      controller.abort()
      return CHAT
    })

    const result = unwrap<BotAskResult>(
      await ask(
        {
          bot: 'Scout',
          prompt: 'Abort during session start',
          ephemeral: true,
          timeoutMs: 5_000
        },
        { signal: controller.signal }
      )
    )

    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: true,
      sessionId: null,
      status: 'error',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4',
      cleanedUp: true
    })
    expect(result.error).toContain('cancelled')
    expect((await readTestHostJournal(current.host, CHAT)).submissions).toHaveLength(0)
    expect(deleteSpy).toHaveBeenCalledWith(runtime, CHAT, { skipBotHandover: true })
  })

  it('does not dispatch the prompt and cleans up ephemeral session when aborted just before sendAgentTurn', async () => {
    const { rig: current, runtime, deleteSpy, ask } = await setupAskHarness()
    const controller = new AbortController()
    const origConversation = current.host.conversation.bind(current.host)
    vi.spyOn(current.host, 'conversation').mockImplementation(async (sessionId) => {
      controller.abort()
      return origConversation(sessionId)
    })

    const result = unwrap<BotAskResult>(
      await ask(
        {
          bot: 'Scout',
          prompt: 'Abort before admission',
          ephemeral: true,
          timeoutMs: 5_000
        },
        { signal: controller.signal }
      )
    )

    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: true,
      sessionId: null,
      status: 'error',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4',
      cleanedUp: true
    })
    expect(result.error).toContain('cancelled')
    expect((await readTestHostJournal(current.host, CHAT)).submissions).toHaveLength(0)
    expect(deleteSpy).toHaveBeenCalledWith(runtime, CHAT, { skipBotHandover: true })
  })

  it('stops the admitted turn when a non-ephemeral request is aborted during sendAgentTurn', async () => {
    const { rig: current, deleteSpy, ask } = await setupAskHarness()
    const controller = new AbortController()
    const cancelSpy = vi.spyOn(current.host.mutations, 'cancel')
    const origSend = current.host.send.bind(current.host)
    vi.spyOn(current.host, 'send').mockImplementation(async (caller, sendParams) => {
      const res = await origSend(caller, sendParams)
      controller.abort()
      return res
    })

    const result = unwrap<BotAskResult>(
      await ask(
        {
          bot: 'Scout',
          prompt: 'Abort right after admission',
          timeoutMs: 5_000
        },
        { signal: controller.signal }
      )
    )

    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: false,
      sessionId: CHAT,
      status: 'error',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4'
    })
    expect(result.error).toContain('cancelled')
    expect(cancelSpy).toHaveBeenCalledWith(
      expect.objectContaining({ callerKey: expect.any(String) }),
      expect.objectContaining({
        envelope: expect.objectContaining({ sessionId: CHAT })
      })
    )
    await expect(cancelSpy.mock.results[0]?.value).resolves.toMatchObject({
      ok: true,
      value: { cancelled: true }
    })
    expect(current.cancelTurn).toHaveBeenCalledTimes(1)
    expect(deleteSpy).not.toHaveBeenCalled()
  })

  it('stops the admitted turn and still cleans up when an ephemeral request is aborted during sendAgentTurn', async () => {
    const { rig: current, runtime, deleteSpy, ask } = await setupAskHarness()
    const controller = new AbortController()
    const cancelSpy = vi.spyOn(current.host.mutations, 'cancel')
    const origSend = current.host.send.bind(current.host)
    vi.spyOn(current.host, 'send').mockImplementation(async (caller, sendParams) => {
      const res = await origSend(caller, sendParams)
      controller.abort()
      return res
    })

    const result = unwrap<BotAskResult>(
      await ask(
        {
          bot: 'Scout',
          prompt: 'Abort ephemeral right after admission',
          ephemeral: true,
          timeoutMs: 5_000
        },
        { signal: controller.signal }
      )
    )

    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: true,
      sessionId: null,
      status: 'error',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4',
      cleanedUp: true
    })
    expect(result.error).toContain('cancelled')
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    await expect(cancelSpy.mock.results[0]?.value).resolves.toMatchObject({
      ok: true,
      value: { cancelled: true }
    })
    expect(current.cancelTurn).toHaveBeenCalledTimes(1)
    expect(deleteSpy).toHaveBeenCalledWith(runtime, CHAT, { skipBotHandover: true })
  })

  it('stops the running turn when aborted while waiting for the verdict', async () => {
    const { rig: current, deleteSpy, ask } = await setupAskHarness()
    const controller = new AbortController()
    const cancelSpy = vi.spyOn(current.host.mutations, 'cancel')
    const pendingAsk = ask(
      {
        bot: 'Scout',
        prompt: 'Abort while running',
        timeoutMs: 5_000
      },
      { signal: controller.signal }
    )
    const clientMessageId = await waitForSubmittedMessageId(current)
    await current.settleAccepted(clientMessageId, 'turn-wait-abort')
    await writeTurn(current, clientMessageId, 'turn-wait-abort', 'running')
    controller.abort()

    const result = unwrap<BotAskResult>(await pendingAsk)
    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: false,
      sessionId: CHAT,
      status: 'error',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4'
    })
    expect(result.error).toContain('cancelled')
    expect(cancelSpy).toHaveBeenCalledTimes(1)
    await expect(cancelSpy.mock.results[0]?.value).resolves.toMatchObject({
      ok: true,
      value: { cancelled: true }
    })
    expect(current.cancelTurn).toHaveBeenCalledTimes(1)
    expect(deleteSpy).not.toHaveBeenCalled()
  })

  it('returns timed_out and cleans up ephemeral sessions when startBotSession exceeds the deadline', async () => {
    const { runtime, startSpy, deleteSpy, ask } = await setupAskHarness()
    let allocatedId: string | undefined
    startSpy.mockImplementation(
      (_runtime, _bot, input) =>
        new Promise<string>(() => {
          allocatedId = input.sessionId
        })
    )

    const result = unwrap<BotAskResult>(
      await ask({
        bot: 'Scout',
        prompt: 'Slow startup',
        ephemeral: true,
        timeoutMs: 60
      })
    )

    expect(result).toMatchObject({
      bot: 'Scout',
      botId: 'bot-scout',
      ephemeral: true,
      sessionId: null,
      status: 'timed_out',
      outcome: null,
      reply: null,
      provider: 'codex',
      model: 'gpt-5.4',
      cleanedUp: true
    })
    expect(result.error).toContain('Timed out')
    expect(deleteSpy).toHaveBeenCalledWith(runtime, allocatedId, { skipBotHandover: true })
  })
})
