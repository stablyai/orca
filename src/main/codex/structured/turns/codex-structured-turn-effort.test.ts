// Codex sends an effort below every level of its model as is, and the API refuses the turn with HTTP 400 (#82734).
import { expect, it } from 'vitest'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { recordAgentSessionRanOptions } from '../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  compileCodexMessageOptions,
  structuredMessageSteeringOptionsDiffer
} from '../../../../shared/agent-session/options/codex-message-compiler'
import { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import { installCodexRequestedSettings } from '../catalog/codex-structured-requested-settings'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { dispatchCodexTurn, startCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'

const MODEL = 'gpt-6.3-astra'
const LEVELS_TO_XHIGH = ['low', 'medium', 'high', 'xhigh']
const LEVELS = [...LEVELS_TO_XHIGH, 'max']

async function codexHost(
  row: Record<string, unknown> | null,
  saved: Record<string, string>,
  openedEffort = 'minimal'
) {
  const store = new AgentModelCatalogStore()
  const { models } = await listCodexModelPages(async () => ({
    data: row ? [{ model: MODEL, ...row }] : [],
    nextCursor: null
  }))
  store.recordSuccess('account', 'codex', { models, origin: 'probe', complete: true }, 'discovery')
  const sent: { method: string; params?: Record<string, unknown> }[] = []
  const request: CodexTurnHost['connection']['request'] = async (method, params) => {
    sent.push({ method, params })
    return { turn: { id: 'turn' } }
  }
  const host = {
    threadId: 'thread',
    options: new Map(Object.entries(saved)),
    reportedOptions: { model: MODEL, effort: openedEffort },
    appliedTurnOptions: { model: MODEL, effort: openedEffort },
    appliedTurnInputOptions: { ...saved },
    catalogAccess: { store, fingerprint: 'account', accountHomePath: '/codex' },
    dispatchEchoes: createCodexDispatchEchoes(),
    turnOpenWaits: createCodexTurnOpenWaits(),
    connection: { request }
  } satisfies CodexTurnHost
  return { host, sent }
}

function row(levels: string[], defaultReasoningEffort?: string) {
  return {
    supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })),
    defaultReasoningEffort
  }
}

it.each([
  ['an unsupported effort runs as the model default', row(LEVELS, 'medium'), 'minimal', 'medium'],
  ['a level above the model runs as its highest', row(LEVELS_TO_XHIGH, 'medium'), 'max', 'xhigh'],
  ['reasoning off is kept', row(LEVELS, 'medium'), 'none', 'none'],
  ['an unsupported ultra runs as the model default', row(LEVELS, 'medium'), 'ultra', 'medium'],
  ['a level Orca does not know is kept', row(LEVELS, 'medium'), 'turbo', 'turbo'],
  ['a supported effort is kept', row(LEVELS, 'medium'), 'high', 'high'],
  ['unknown levels keep the pick', { defaultReasoningEffort: 'medium' }, 'minimal', 'minimal'],
  ['an unlisted model keeps the pick', null, 'minimal', 'minimal'],
  ['an empty level list keeps the pick', row([]), 'high', 'high'],
  ['no known default sends none', row(LEVELS), 'minimal', undefined]
])('%s', async (_name, listed, effort, runs) => {
  const saved = { model: MODEL, effort }
  const { host, sent } = await codexHost(listed, saved)

  await startCodexTurn(host, {
    clientMessageId: 'first',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
    executionOptions: saved,
    turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(host), saved)
  })

  expect(sent.map(({ method }) => method)).toEqual(['turn/start'])
  expect(sent[0].params?.effort).toBe(runs)
  expect(sent[0].params?.collaborationMode).toMatchObject({
    settings: { model: MODEL, reasoning_effort: runs ?? null }
  })
  expect(host.appliedTurnOptions.effort).toBe(runs)
  // The saved pick stays, so the same pick on a later message is no settings change.
  expect(Object.fromEntries(host.options)).toEqual(saved)
  const steering = { kind: 'codex', compiler: captureCodexMessageCompilerInputs(host) } as const
  expect(structuredMessageSteeringOptionsDiffer(steering, saved)).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(steering, undefined)).toBe(false)
  expect(structuredMessageSteeringOptionsDiffer(steering, { ...saved, effort: 'low' })).toBe(true)
})

it.each([
  ['reasoning off', row(LEVELS, 'medium'), 'none'],
  ['an effort of a model with an empty level list', row([]), 'high']
])('keeps %s on every message of a chat opened with it', async (_name, listed, opened) => {
  let record: AgentSessionRecord = {
    ...agentSessionRecordFixture(),
    options: { model: MODEL }
  }
  const modes: unknown[] = []
  for (const clientMessageId of ['first', 'second']) {
    const saved = record.options ?? {}
    const { host, sent } = await codexHost(listed, saved, opened)
    const outcome = await dispatchCodexTurn(
      host,
      {
        sessionId: record.sessionId,
        clientMessageId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
        turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(host), saved)
      },
      1000
    )
    modes.push(sent[0].params?.collaborationMode)
    record = recordAgentSessionRanOptions(record, {
      sessionId: record.sessionId,
      fence: record.lease.runtimeFence,
      model: MODEL,
      options: 'ranOptions' in outcome ? { ...outcome.ranOptions } : {},
      models: undefined,
      now: 3_000
    })
  }

  expect(record.options).toMatchObject({ effort: opened })
  expect(modes).toMatchObject([
    { settings: { reasoning_effort: opened } },
    { settings: { reasoning_effort: opened } }
  ])
})

const EARLIER_MODEL = 'earlier-model'

// `opened` is what Codex reported when the chat opened, `last` what its last turn ran, both on `from`.
it.each([
  {
    name: 'persistent becomes the default of a model without it, and stays so',
    from: EARLIER_MODEL,
    opened: 'persistent',
    last: 'persistent',
    listed: row([...LEVELS, 'ultra'], 'low'),
    runs: ['low', 'low'],
    saves: 'low'
  },
  {
    name: 'max becomes the default, not the nearest lower level',
    from: EARLIER_MODEL,
    opened: 'max',
    last: 'max',
    listed: row(LEVELS_TO_XHIGH, 'low'),
    runs: ['low'],
    saves: 'low'
  },
  {
    name: 'a level below every listed one becomes the default',
    from: EARLIER_MODEL,
    opened: 'minimal',
    last: 'minimal',
    listed: row(LEVELS, 'medium'),
    runs: ['medium'],
    saves: 'medium'
  },
  {
    name: 'a model with no known default gets none, and stays so',
    from: EARLIER_MODEL,
    opened: 'persistent',
    last: 'persistent',
    listed: row(LEVELS),
    runs: [undefined, undefined],
    saves: undefined
  },
  {
    name: 'with no known default, a later message can send the opening level without saving it',
    from: EARLIER_MODEL,
    opened: 'low',
    last: 'persistent',
    listed: row(LEVELS),
    runs: [undefined, 'low'],
    saves: undefined
  },
  {
    name: 'a level only reported at opening becomes the default without being saved',
    from: EARLIER_MODEL,
    opened: 'persistent',
    last: undefined,
    listed: row(LEVELS, 'medium'),
    runs: ['medium'],
    saves: undefined
  },
  {
    name: 'a level the new model has is kept',
    from: EARLIER_MODEL,
    opened: 'high',
    last: 'high',
    listed: row(LEVELS, 'medium'),
    runs: ['high'],
    saves: 'high'
  },
  {
    name: 'an unlisted model keeps the level',
    from: EARLIER_MODEL,
    opened: 'persistent',
    last: 'persistent',
    listed: null,
    runs: ['persistent'],
    saves: 'persistent'
  },
  {
    name: 'reasoning off is kept',
    from: EARLIER_MODEL,
    opened: 'none',
    last: 'none',
    listed: row(LEVELS, 'medium'),
    runs: ['none'],
    saves: 'none'
  },
  {
    name: 'the same model keeps a level its list lacks',
    from: MODEL,
    opened: 'persistent',
    last: 'persistent',
    listed: row(LEVELS, 'medium'),
    runs: ['persistent'],
    saves: 'persistent'
  }
])('a message without a level: $name', async ({ from, opened, last, listed, runs, saves }) => {
  const { host, sent } = await codexHost(listed, { model: MODEL })
  const session: CodexTurnHost = {
    ...host,
    reportedOptions: { model: from, effort: opened },
    appliedTurnOptions: { model: from, ...(last ? { effort: last } : {}) }
  }
  const picked = last ?? opened
  let unpickedChat: AgentSessionRecord = {
    ...agentSessionRecordFixture(),
    options: { model: MODEL }
  }
  let pickedChat: AgentSessionRecord = {
    ...agentSessionRecordFixture(),
    options: { model: MODEL, effort: picked }
  }

  for (const [index, effort] of runs.entries()) {
    const clientMessageId = `message-${index}`
    const executionOptions = { model: MODEL }
    const turnOptions = compileCodexMessageOptions(
      captureCodexMessageCompilerInputs(session),
      executionOptions
    )
    expect(turnOptions).toEqual({ model: MODEL })
    const outcome = await dispatchCodexTurn(
      session,
      {
        sessionId: unpickedChat.sessionId,
        clientMessageId,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
        executionOptions,
        turnOptions
      },
      1000
    )
    // Codex echoed the message, so the next one does not wait for this turn to open.
    session.dispatchEchoes.settle(clientMessageId)
    expect(sent[index].params).not.toHaveProperty('effort')
    expect(sent[index].params?.collaborationMode).toMatchObject({
      settings: { model: MODEL, reasoning_effort: effort ?? null }
    })
    const save = (record: AgentSessionRecord) =>
      recordAgentSessionRanOptions(record, {
        sessionId: record.sessionId,
        fence: record.lease.runtimeFence,
        model: MODEL,
        options: 'ranOptions' in outcome ? { ...outcome.ranOptions } : {},
        models: undefined,
        now: 3_000
      })
    unpickedChat = save(unpickedChat)
    pickedChat = save(pickedChat)
  }

  expect(sent).toHaveLength(runs.length)
  expect(unpickedChat.options?.effort).toBe(saves)
  expect(pickedChat.options?.effort).toBe(picked)
})

it('installs the model default for work that starts without a turn, and remembers the pick', async () => {
  const saved = { model: MODEL, effort: 'minimal' }
  const { host, sent } = await codexHost(row(LEVELS, 'medium'), saved)
  const session = { ...host, fence: 1, appliedSettings: new CodexAppliedSettings() }

  const installed = await installCodexRequestedSettings(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the install reads only these session fields.
    session as unknown as Parameters<typeof installCodexRequestedSettings>[0],
    { fence: 1, executionOptions: saved },
    1000,
    () => true,
    false
  )

  expect(installed).toEqual({ ok: true })
  expect(sent).toEqual([
    {
      method: 'thread/settings/update',
      params: { threadId: 'thread', model: MODEL, effort: 'medium' }
    }
  ])
  expect(session.appliedTurnOptions.effort).toBe('medium')
  expect(session.appliedTurnInputOptions.effort).toBe('minimal')
})

async function coldBotKickoff(listModels: (activeTurnIds: Set<string>) => unknown) {
  const saved = { model: MODEL, effort: 'minimal' }
  const { host, sent } = await codexHost(null, saved)
  const activeTurnIds = new Set<string>()
  const request = host.connection.request
  host.connection.request = async (method, params) => {
    const answer = await request(method, params)
    return method === 'model/list' ? listModels(activeTurnIds) : answer
  }
  await startCodexTurn(
    { ...host, activeTurnIds },
    {
      clientMessageId: 'kickoff',
      body: {
        kind: 'message',
        role: 'user',
        origin: 'bot-created',
        blocks: [{ type: 'text', text: 'go' }]
      },
      executionOptions: saved,
      turnOptions: compileCodexMessageOptions(captureCodexMessageCompilerInputs(host), saved)
    }
  )
  expect(Object.fromEntries(host.options)).toEqual(saved)
  return sent
}

it.each([
  [
    'the model default once a cold host lists its models',
    () => ({ data: [{ model: MODEL, ...row(LEVELS, 'medium') }] }),
    'medium'
  ],
  [
    'the saved effort when a cold host cannot list its models',
    () => Promise.reject(new Error('Catalog unavailable')),
    'minimal'
  ]
])('starts a bot on %s', async (_name, listModels, effort) => {
  const sent = await coldBotKickoff(listModels)

  expect(sent.map(({ method }) => method)).toEqual(['model/list', 'turn/start'])
  expect(sent[1].params).toMatchObject({
    effort,
    collaborationMode: { settings: { reasoning_effort: effort } }
  })
})

it('steers a bot kickoff into a turn that opens while a cold host lists its models', async () => {
  const sent = await coldBotKickoff((activeTurnIds) => {
    activeTurnIds.add('turn')
    return { data: [] }
  })

  expect(sent.map(({ method }) => method)).toEqual(['model/list', 'turn/steer'])
})
