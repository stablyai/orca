import { afterEach, expect, it, vi } from 'vitest'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { structuredAgentSessionCurrentOptions } from '../../native-chat/agent-session-wire/options/structured-agent-session-current-options'
import {
  IN_PROCESS_OPTIONS_READER,
  readStructuredAgentSessionOptionsAtRest
} from '../../native-chat/agent-session-wire/options/structured-agent-session-resting-options'
import type { SessionConfigOption, SessionUpdate } from '../generated/acp-protocol.generated'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { acpChildConfirmIdle } from '../session/acp-child-relay-open-work'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import { isAcpReadySession } from '../session/children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { CURSOR_ACP_DIALECT } from './cursor-dialect'

afterEach(async () => {
  vi.useRealTimers()
  await removeScriptedAcpRunFolders()
})

// Cursor can send its own notices as reply chunks and then end the prompt normally.
function endingOf(...chunks: (string | SessionUpdate)[]) {
  const lane = new AcpTimelineTranslator({
    sessionId: 'root',
    dialect: CURSOR_ACP_DIALECT,
    agentName: 'Cursor'
  })
  lane.openPrompt('prompt-1', 1)
  const events = [
    ...chunks.flatMap((chunk, index) => {
      const update =
        typeof chunk === 'string'
          ? { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }
          : chunk
      return lane.notification('session/update', { sessionId: 'root', update }, index + 2)
    }),
    ...lane.promptResult('prompt-1', { stopReason: 'end_turn' }, chunks.length + 2)
  ]
  const end = events.find((event) => event.type === 'turn.end')
  const status = events.flatMap((event) =>
    event.type === 'item.update' && event.body.kind === 'status' ? [event.body] : []
  )[0]
  return { outcome: end?.type === 'turn.end' ? end.outcome : undefined, status: status?.text }
}

it('fails the turn on Cursor transport notices, including after partial execution', () => {
  const error = 'Error: RetriableError: [unavailable] upstream connect error'
  for (const notice of [error, 'Error: RetriableError: Connection stalled repeatedly']) {
    expect(endingOf(`\n\n${notice}`)).toEqual({ outcome: 'failure', status: notice })
  }
  for (const status of ['completed', 'failed'] as const) {
    const call: SessionUpdate = {
      sessionUpdate: 'tool_call',
      toolCallId: 'write',
      title: 'Write',
      status
    }
    expect(endingOf('Writing', call, `\n\n${error}`)).toEqual({ outcome: 'failure', status: error })
  }
  expect(endingOf(`\n\n${error}`, 'Recovered.')).toEqual({ outcome: 'success', status: undefined })
  expect(endingOf('Example: ', error).outcome).toBe('success')
  expect(endingOf(`\n\n${error}\n(quoted)`).outcome).toBe('success')
})

// Sent as cursor-agent 2026.12.10 presents a Task call, whose prompt then ends either way.
async function idleAnswersAfterTask(rawOutput: Record<string, unknown>) {
  vi.useFakeTimers({ now: 0, toFake: ['Date'] })
  const { session, agent } = await acquireScriptedAcpRun({
    toolFree: false,
    spec: CURSOR_LAUNCH_SPEC
  })
  if (!isAcpReadySession(session)) {
    throw new Error('expected ready ACP session')
  }
  agent.on('session/prompt', (frame) => {
    const call = { toolCallId: 'task-1', title: 'Task: Run the migrations' }
    for (const update of [
      {
        sessionUpdate: 'tool_call',
        ...call,
        kind: 'other',
        status: 'pending',
        rawInput: { _toolName: 'task', prompt: 'Run the migrations' }
      },
      { sessionUpdate: 'tool_call_update', ...call, status: 'completed', rawOutput }
    ]) {
      agent.notify('session/update', { sessionId: 'agent-1', update })
    }
    agent.reply(frame, { stopReason: 'end_turn' })
  })
  const prompt = [{ type: 'text' as const, text: 'migrate' }]
  session.turns.dispatch({ clientMessageId: 'p1', prompt, requestedAt: 0 }, 'steer')
  await tick()
  expect(session.turns.running).toBe(false)
  const minute = 60_000
  return Promise.all([35, 59, 61].map((at) => acpChildConfirmIdle(session, at * minute)))
}

it('keeps the agent for a bounded time while a background subagent outlives its prompt', async () => {
  expect(await idleAnswersAfterTask({ isBackground: true })).toEqual([
    'unknown',
    'unknown',
    undefined
  ])
  expect(await idleAnswersAfterTask({ durationMs: 900, isBackground: false })).toEqual([
    undefined,
    undefined,
    undefined
  ])
})

const CURSOR_LISTED_MODELS: AgentSessionModelOption[] = [
  { id: 'default', label: 'Auto', isDefault: false, efforts: [], supportsFastMode: false },
  {
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
      { value: 'extra-high', label: 'Extra high' }
    ],
    defaultEffort: 'medium',
    supportsFastMode: true,
    defaultFastMode: false
  },
  {
    id: 'claude-opus-4-6',
    label: 'Claude Opus 4.6',
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' },
      { value: 'max', label: 'Max' }
    ],
    defaultEffort: 'high',
    supportsFastMode: true,
    defaultFastMode: false
  },
  {
    id: 'grok-4.6',
    label: 'Grok 4.6',
    isDefault: false,
    efforts: [
      { value: 'low', label: 'Low' },
      { value: 'high', label: 'High' }
    ],
    defaultEffort: 'low',
    supportsFastMode: false
  }
]

async function readCursorRestingOptions(
  stored: Record<string, string>,
  catalog: { origin: 'live'; models: AgentSessionModelOption[] } | { origin: 'unknown' } = {
    origin: 'live',
    models: CURSOR_LISTED_MODELS
  }
) {
  const definition = acpStructuredAgentDefinition(CURSOR_LAUNCH_SPEC)
  const deps = {
    store: {
      getConversation: () => ({
        sessionId: 'cursor-chat-1',
        provider: 'cursor',
        options: stored,
        providerHandleChain: []
      })
    },
    agents: {
      definition: (agent: string) => (agent === 'cursor' ? definition : null)
    },
    modelCatalog: {
      read: async () =>
        catalog.origin === 'live'
          ? {
              origin: 'live' as const,
              models: catalog.models,
              fastModeSupport: { supported: true as const }
            }
          : { origin: 'unknown' as const }
    }
  }
  return readStructuredAgentSessionOptionsAtRest(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: readStructuredAgentSessionOptionsAtRest only calls store.getConversation, agents.definition, and modelCatalog.read under IN_PROCESS_OPTIONS_READER.
    deps as unknown as Parameters<typeof readStructuredAgentSessionOptionsAtRest>[0],
    'cursor-chat-1',
    IN_PROCESS_OPTIONS_READER,
    { records: null }
  )
}

it('resolves saved Cursor CLI model ids and effort aliases to the listed chat options at rest', async () => {
  const auto = await readCursorRestingOptions({ model: 'auto' })
  expect(auto.current).toEqual({ model: 'default', defaulted: [] })
  expect(auto.models.map((row) => row.id)).toEqual(CURSOR_LISTED_MODELS.map((row) => row.id))

  const codexFast = await readCursorRestingOptions({ model: 'gpt-5.3-codex-xhigh-fast' })
  expect(codexFast.current).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'extra-high',
    fastMode: true,
    defaulted: []
  })
  expect(codexFast.models.map((row) => row.id)).toEqual(CURSOR_LISTED_MODELS.map((row) => row.id))

  // Resolving a Claude id would send the listed model without the thinking choice the id carries.
  for (const model of ['claude-4.6-opus-high', 'claude-4.6-opus-high-thinking-fast']) {
    const claude = await readCursorRestingOptions({ model })
    expect(claude.current).toEqual({ model, defaulted: [] })
  }

  const prefixedGrok = await readCursorRestingOptions({ model: 'cursor-grok-4.6-high' })
  expect(prefixedGrok.current).toEqual({
    model: 'grok-4.6',
    effort: 'high',
    defaulted: []
  })

  const explicitOverrides = await readCursorRestingOptions({
    model: 'gpt-5.3-codex-xhigh-fast',
    effort: 'low',
    fastMode: 'false'
  })
  expect(explicitOverrides.current).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'low',
    fastMode: false,
    defaulted: []
  })

  const listedWithCliEffort = await readCursorRestingOptions({
    model: 'gpt-5.3-codex',
    effort: 'xhigh'
  })
  expect(listedWithCliEffort.current).toEqual({
    model: 'gpt-5.3-codex',
    effort: 'extra-high',
    defaulted: []
  })

  const retired = await readCursorRestingOptions({ model: 'retired-model-high' })
  expect(retired.current).toEqual({ model: 'retired-model-high', defaulted: [] })
  expect(retired.models.some((row) => row.id === 'retired-model-high')).toBe(true)

  const unknownCatalog = await readCursorRestingOptions({ model: 'auto' }, { origin: 'unknown' })
  expect(unknownCatalog.current).toEqual({ model: 'auto', defaulted: [] })
})

it('matches saved Cursor CLI models against live reported options so model, effort, and Fast confirm', async () => {
  const definition = acpStructuredAgentDefinition(CURSOR_LAUNCH_SPEC)

  const codexStored = { model: 'gpt-5.3-codex-xhigh-fast' }
  const codexResting = await readCursorRestingOptions(codexStored)
  const codexLive = structuredAgentSessionCurrentOptions({
    agent: 'cursor',
    restingRules: definition.restingOptions,
    stored: codexStored,
    reported: {
      models: CURSOR_LISTED_MODELS,
      current: {
        model: 'gpt-5.3-codex',
        effort: 'extra-high',
        fastMode: true,
        confirmed: ['model', 'effort', 'fastMode']
      }
    },
    selected: codexResting,
    restingOptions: codexResting,
    displayDefault: undefined,
    projectCurrent: undefined
  })
  expect(codexLive.current).toMatchObject({
    model: 'gpt-5.3-codex',
    effort: 'extra-high',
    fastMode: true
  })
  expect(codexLive.confirmed).toEqual(['model', 'effort', 'fastMode'])

  const autoStored = { model: 'auto' }
  const autoResting = await readCursorRestingOptions(autoStored)
  const autoLive = structuredAgentSessionCurrentOptions({
    agent: 'cursor',
    restingRules: definition.restingOptions,
    stored: autoStored,
    reported: {
      models: CURSOR_LISTED_MODELS,
      current: {
        model: 'default',
        confirmed: ['model']
      }
    },
    selected: autoResting,
    restingOptions: autoResting,
    displayDefault: undefined,
    projectCurrent: undefined
  })
  expect(autoLive.current.model).toBe('default')
  expect(autoLive.confirmed).toEqual(['model'])

  const standardSpeedStored = { model: 'gpt-5.3-codex-xhigh' }
  const standardSpeedResting = await readCursorRestingOptions(standardSpeedStored)
  expect(standardSpeedResting.current.fastMode).toBe(false)
  const standardSpeedLive = structuredAgentSessionCurrentOptions({
    agent: 'cursor',
    restingRules: definition.restingOptions,
    stored: standardSpeedStored,
    reported: {
      models: CURSOR_LISTED_MODELS,
      current: {
        model: 'gpt-5.3-codex',
        effort: 'extra-high',
        fastMode: false,
        confirmed: ['model', 'effort', 'fastMode']
      }
    },
    selected: standardSpeedResting,
    restingOptions: standardSpeedResting,
    displayDefault: undefined,
    projectCurrent: undefined
  })
  expect(standardSpeedLive.current).toMatchObject({
    model: 'gpt-5.3-codex',
    effort: 'extra-high',
    fastMode: false
  })
  expect(standardSpeedLive.confirmed).toEqual(['model', 'effort', 'fastMode'])
})

const cursorConfig = (current: { thinking: string; fastMode: string }): SessionConfigOption[] => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'auto',
    options: [
      { value: 'auto', name: 'Auto' },
      { value: 'claude-opus-4-8', name: 'Claude Opus 4.8' }
    ]
  },
  {
    id: 'thinking',
    name: 'Thinking',
    category: 'model_config',
    type: 'select',
    currentValue: current.thinking,
    options: [
      { value: 'false', name: 'Off' },
      { value: 'true', name: 'On' }
    ]
  },
  {
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'low',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'high', name: 'High' }
    ]
  },
  {
    id: 'fast',
    name: 'Fast mode',
    category: 'mode',
    type: 'select',
    currentValue: current.fastMode,
    options: [
      { value: 'false', name: 'Off' },
      { value: 'true', name: 'On' }
    ]
  }
]

it.each([
  {
    alias: 'claude-opus-4-8-thinking-low',
    current: { thinking: 'false', fastMode: 'true' },
    expected: [
      ['model', 'claude-opus-4-8'],
      ['thinking', 'true'],
      ['effort', 'high'],
      ['fastMode', 'false']
    ]
  },
  {
    alias: 'claude-opus-4-8-thinking-low-fast',
    current: { thinking: 'false', fastMode: 'false' },
    expected: [
      ['model', 'claude-opus-4-8'],
      ['thinking', 'true'],
      ['effort', 'high'],
      ['fastMode', 'true']
    ]
  },
  {
    alias: 'claude-opus-4-8-low',
    current: { thinking: 'true', fastMode: 'true' },
    expected: [
      ['model', 'claude-opus-4-8'],
      ['thinking', 'false'],
      ['effort', 'high'],
      ['fastMode', 'false']
    ]
  }
])(
  'applies an explicit effort on $alias without losing its thinking and Fast',
  async ({ alias, current, expected }) => {
    const options = new AcpStructuredOptions(CURSOR_ACP_DIALECT)
    options.adoptSession({ configOptions: cursorConfig(current) }, 'new')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: option application reads only spec and options
    const session = { spec: CURSOR_LAUNCH_SPEC, options } as AcpStructuredSession
    const written: [string, string][] = []
    await applyAcpMessageOptions(
      session,
      { model: alias, effort: 'high' },
      async (key, value) => {
        written.push([key, value])
      },
      () => true
    )
    expect(written).toEqual(expected)
  }
)
