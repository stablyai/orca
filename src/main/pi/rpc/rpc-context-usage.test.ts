import { afterEach, expect, it, vi } from 'vitest'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { piScriptedChild } from './pi-scripted-child.test-fixture'
import { PiRpcContextUsage } from './rpc-context-usage'
import { PiRpcSessionAdapter } from './rpc-session-adapter'

afterEach(() => vi.restoreAllMocks())

async function openPi(
  openStats = (): unknown => ({
    contextUsage: { tokens: 1_000, contextWindow: 272_000, percent: null }
  })
) {
  // Set to stand for a switch Pi makes on its own, as an extension's `pi.setModel` does.
  let stateModel: { provider: string; id: string; contextWindow: number } | undefined
  let stats = openStats
  const usage: Extract<ProviderTimelineEvent, { type: 'context.usage' }>['usage'][] = []
  const apply = JsonlRpcTimelineLane.prototype.apply
  vi.spyOn(JsonlRpcTimelineLane.prototype, 'apply').mockImplementation(function (
    this: JsonlRpcTimelineLane,
    events
  ) {
    usage.push(...events.flatMap((event) => (event.type === 'context.usage' ? [event.usage] : [])))
    apply.call(this, events)
  })
  const child = piScriptedChild({
    model: { provider: 'openai-codex', id: 'gpt-6.1-sol', reasoning: true, contextWindow: 272_000 }
  })
  child.holdHandshakes = false
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi requires a scripted launch and transport')
  }
  const settled = Promise.withResolvers<void>()
  const adapter = new PiRpcSessionAdapter({
    resolveLaunch: resolvePiLaunch,
    openConnection: (launch, handlers) => {
      // As Pi reports a turn before its run ends (capture `steer-followup.jsonl`).
      const connection = openPiConnection(launch, {
        ...handlers,
        onRecord: (frame) => {
          if (frame.type === 'agent_end') {
            handlers.onRecord?.({ type: 'turn_end', message: { role: 'assistant', content: [] } })
          }
          handlers.onRecord?.(frame)
        }
      })
      const request = connection.request.bind(connection)
      connection.request = async (command, params, options) =>
        command === 'get_entries'
          ? { entries: [], leafId: null }
          : command === 'get_session_stats'
            ? stats()
            : command === 'get_state' && stateModel
              ? Object.assign({}, await request(command, params, options), { model: stateModel })
              : request(command, params, options)
      return connection
    },
    readProcessStartTime,
    logger: recordingStructuredAgentSessionLogger().logger,
    onLifecycle: () => {},
    onSettled: () => settled.resolve()
  })
  const { acquisitionGeneration } = await adapter.acquire({
    identity: {
      sessionId: 'chat',
      workspaceId: 'workspace',
      hostId: 'local',
      agent: 'pi',
      providerHandle: null
    },
    fence: 1,
    spawnToken: 'spawn',
    events: {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      tryAppendTransition: (transition) => {
        transition.onResolved?.(transition.steps.map(() => ({ kind: 'committed', wrote: true })))
        transition.onPublished?.()
        return { accepted: true }
      }
    }
  })
  await adapter.open({
    sessionId: 'chat',
    fence: 1,
    acquisitionGeneration,
    signal: new AbortController().signal
  })
  const turn = async (executionOptions?: { model: string }) => {
    await adapter.dispatch({
      sessionId: 'chat',
      fence: 1,
      clientMessageId: 'message-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] },
      executionOptions
    })
    await settled.promise
    await vi.waitFor(() => expect(adapter.holdsDispatch('chat')).toBe(false))
  }
  const pick = (value: string) =>
    adapter.setOption({ sessionId: 'chat', fence: 1, key: 'model', value })
  const switchOnItsOwn = (model: NonNullable<typeof stateModel>) => {
    stateModel = model
  }
  const statsFail = () => {
    stats = () => {
      throw new Error('Pi stopped answering')
    }
  }
  return { adapter, usage, turn, pick, switchOnItsOwn, statsFail }
}

const report = (model: string) => ({ kind: 'report', model, usedTokens: 1_000 })

// A switch reads the usage back against the new model, so the ring never shows unknown.
const switchedTurnUsage = [
  report('openai-codex/gpt-6.1-sol'),
  report('openai-codex/gpt-5.5'),
  report('openai-codex/gpt-5.5'),
  undefined
]

it('keeps a turn usage when the prompt switched Pi off its default model', async () => {
  const { adapter, usage, turn } = await openPi()
  try {
    await turn({ model: 'openai-codex/gpt-5.5' })
    expect(usage.map(({ used }) => used)).toMatchObject(switchedTurnUsage)
  } finally {
    await adapter.closeAll()
  }
})

it('keeps a turn usage after the model was picked while Pi was idle', async () => {
  const { adapter, usage, turn, pick } = await openPi()
  try {
    await pick('openai-codex/gpt-5.5')
    await turn()
    expect(usage.map(({ used }) => used)).toMatchObject(switchedTurnUsage)
  } finally {
    await adapter.closeAll()
  }
})

it('keeps the usage shown while models are picked back and forth', async () => {
  const { adapter, usage, pick } = await openPi()
  try {
    await pick('openai-codex/gpt-5.5')
    await pick('openai-codex/gpt-6.1-sol')
    await vi.waitFor(() => expect(usage).toHaveLength(3))
    expect(usage.map(({ used }) => used)).toMatchObject([
      report('openai-codex/gpt-6.1-sol'),
      report('openai-codex/gpt-5.5'),
      report('openai-codex/gpt-6.1-sol')
    ])
  } finally {
    await adapter.closeAll()
  }
})

it('keeps a turn usage when Pi switched its model during the turn', async () => {
  const { adapter, usage, turn, switchOnItsOwn } = await openPi()
  try {
    switchOnItsOwn({ provider: 'openai-codex', id: 'gpt-5.5', contextWindow: 400_000 })
    await turn()
    await vi.waitFor(() => expect(usage).toHaveLength(3))
    expect(usage.map(({ used }) => used)).toMatchObject([
      report('openai-codex/gpt-6.1-sol'),
      report('openai-codex/gpt-6.1-sol'),
      report('openai-codex/gpt-5.5')
    ])
  } finally {
    await adapter.closeAll()
  }
})

it('keeps the last turn usage shown when a reopened Pi states none', async () => {
  const { adapter, usage } = await openPi(() => ({}))
  try {
    // Startup sees the model for the first time; an unknown here would blank the persisted ring.
    await vi.waitFor(() => expect(usage).toHaveLength(1))
    expect(usage).toEqual([{ window: { tokens: 272_000, capturedAt: expect.any(Number) } }])
  } finally {
    await adapter.closeAll()
  }
})

it('shows a replacement Pi fresh usage rather than the old conversation percent', async () => {
  const { adapter, usage } = await openPi(() => ({
    contextUsage: { tokens: 0, contextWindow: 272_000, percent: 0 }
  }))
  try {
    await vi.waitFor(() => expect(usage).toHaveLength(1))
    expect(usage.map(({ used }) => used)).toMatchObject([
      { kind: 'report', model: 'openai-codex/gpt-6.1-sol', usedTokens: 0, percentage: 0 }
    ])
  } finally {
    await adapter.closeAll()
  }
})

it('shows the switched model usage as unknown when Pi cannot state it', async () => {
  const { adapter, usage, pick, statsFail } = await openPi()
  try {
    await vi.waitFor(() => expect(usage).toHaveLength(1))
    statsFail()
    await pick('openai-codex/gpt-5.5')
    await vi.waitFor(() => expect(usage).toHaveLength(2))
    expect(usage.map(({ used }) => used)).toMatchObject([
      report('openai-codex/gpt-6.1-sol'),
      { kind: 'unknown' }
    ])
  } finally {
    await adapter.closeAll()
  }
})

it('reads usage back for a first sighting or a switch, marking unknown only on a switch', () => {
  const context = new PiRpcContextUsage()
  const model = { provider: 'p', id: 'm', reasoning: false, contextWindow: 10 }
  expect(context.setModel(model, 1)).toEqual({
    readBack: true,
    events: [{ type: 'context.usage', usage: { window: { tokens: 10, capturedAt: 1 } } }]
  })
  expect(context.setModel(model, 2).readBack).toBe(false)
  expect(context.setModel({ ...model, id: 'n' }, 3)).toMatchObject({
    readBack: true,
    events: [{ usage: { used: { kind: 'unknown' } } }]
  })
})

it('carries a verified request through stats until a switch, compaction or an unknown count', () => {
  const context = new PiRpcContextUsage()
  const model = { provider: 'p', id: 'first', contextWindow: 100 }
  context.setModel(model, 1)
  const live = (at: number, cacheWrite = 0, cacheRead = 0, input = 10) =>
    context.live({ input, output: 5, cacheWrite, cacheRead }, at)
  const stats = (at: number, tokens: number | null = 40) =>
    context.stats({ contextUsage: { tokens, contextWindow: 100 } }, at)
  const unknown = [{ usage: { lastRequest: { kind: 'unknown' } } }]
  expect(stats(2)).toMatchObject(unknown)
  expect(live(3)).toMatchObject(unknown)
  const measured = { kind: 'measured', freshInputTokens: 17, cacheReadTokens: 23, capturedAt: 4 }
  expect(live(4, 7, 23)).toMatchObject([{ usage: { lastRequest: measured } }])
  expect(stats(5)).toMatchObject([
    { usage: { used: { kind: 'report', usedTokens: 40 }, lastRequest: measured } }
  ])
  expect(live(6)).toMatchObject([
    { usage: { lastRequest: { kind: 'measured', freshInputTokens: 10, cacheReadTokens: 0 } } }
  ])
  expect(live(7, 0, 0, 0)).toMatchObject(unknown)
  expect(context.setModel({ provider: 'p', id: 'second' }, 8).events).toEqual([
    {
      type: 'context.usage',
      usage: {
        used: { kind: 'unknown', capturedAt: 8 },
        lastRequest: { kind: 'unknown', capturedAt: 8 }
      }
    }
  ])
  expect(stats(9)).toMatchObject(unknown)
  expect(live(10)).toMatchObject(unknown)
  expect(live(11, 4)).toMatchObject([
    { usage: { lastRequest: { kind: 'measured', freshInputTokens: 14 } } }
  ])
  expect(context.compacting()).toMatchObject(unknown)
  context.compacted({ estimatedTokensAfter: 15 })
  expect(stats(12, null)).toMatchObject([
    { usage: { used: { kind: 'estimate' }, lastRequest: { kind: 'unknown' } } }
  ])
  expect(live(13)).toMatchObject(unknown)
  live(14, 0, 10)
  expect(stats(15, null)).toMatchObject(unknown)
  expect(stats(16)).toMatchObject(unknown)
})
