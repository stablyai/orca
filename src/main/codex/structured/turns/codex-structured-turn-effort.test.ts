// Codex sends an effort below every level of its model as is, and the API refuses the turn with HTTP 400 (#82734).
import { expect, it } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { readLiveCodexSessionOptions } from '../catalog/codex-structured-session-options'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  pickAgentSessionOption,
  recordAgentSessionRanOptions
} from '../../../runtime/agent-session/records/agent-session-record-options'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import {
  compileCodexMessageOptions,
  structuredMessageSteeringOptionsDiffer
} from '#shared/agent-session/options/codex-message-compiler'
import { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import { installCodexRequestedSettings } from '../catalog/codex-structured-requested-settings'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import { changeCodexThreadGoalWithSettings } from '../threads/codex-structured-thread-goal'
import { translateCodexNotification } from '../session-lifecycle/codex-structured-provider-events'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { dispatchCodexTurn, startCodexTurn } from './codex-structured-turn-start'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { createCodexTurnOpenWaits } from './codex-structured-turn-open-wait'
import { CODEX_STRUCTURED_AGENT } from '../launch/codex-structured-agent-definition'
import { captureStructuredExecutionOptions } from '../../../native-chat/agent-session-wire/options/structured-agent-session-execution-options'
import { readStructuredAgentSessionOptions } from '../../../native-chat/agent-session-wire/options/structured-agent-session-options-read'
import { IN_PROCESS_OPTIONS_READER } from '../../../native-chat/agent-session-wire/options/structured-agent-session-resting-options'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { codexLiveSwitchDefaults } from '#shared/agent-launch/picker/agent-launch-picker-codex-defaults'
import { applyAgentPickerEdit } from '#shared/agent-launch/picker/agent-launch-picker-edits'
import { structuredAgentSessionSeedCatalog } from '#shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import {
  acceptedStructuredSessionSelectionOutcome,
  createStructuredAgentSessionOptionsWriteOwner
} from '#shared/agent-session/options/reconciliation/structured-agent-session-options-write-owner'
import {
  createStructuredSessionSelectionController,
  type SelectionOperation,
  type SelectionOutcome
} from '#shared/agent-session/options/selection/structured-agent-session-selection-operations'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '#shared/agent-session/options/structured-agent-session-options'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView,
  structuredAgentSessionShownSnapshot
} from '#shared/agent-session/options/view/structured-agent-session-option-view'

const MODEL = 'gpt-6.3-astra'
const LEVELS_TO_XHIGH = ['low', 'medium', 'high', 'xhigh']
const LEVELS = [...LEVELS_TO_XHIGH, 'max']

async function codexHost(
  row: Record<string, unknown> | null,
  saved: Record<string, string>,
  openedEffort = 'minimal',
  verified = false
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
  const access = verified ? { read: () => store.get('account') } : {}
  const host = {
    threadId: 'thread',
    options: new Map(Object.entries(saved)),
    reportedOptions: { model: MODEL, effort: openedEffort },
    appliedTurnOptions: { model: MODEL, effort: openedEffort },
    appliedTurnInputOptions: { ...saved },
    catalogAccess: { store, fingerprint: 'account', accountHomePath: '/codex', ...access },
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

type CarriedCase = [
  name: string,
  /** The effort Codex reported at opening, which the last turn also ran unless `last` says otherwise. */
  opened: string,
  listed: ReturnType<typeof row> | null,
  /** What each message in turn sends. */
  runs: (string | undefined)[],
  /** `from` is the model before; `saves` is what a chat without a pick keeps, if not what ran last. */
  history?: { from?: string; last?: string | null; saves?: string | null; verified?: boolean }
]

it.each<CarriedCase>([
  [
    'persistent becomes the default',
    'persistent',
    row([...LEVELS, 'ultra'], 'low'),
    ['low', 'low']
  ],
  ['max becomes the default, not the nearest level', 'max', row(LEVELS_TO_XHIGH, 'low'), ['low']],
  [
    'a level below every listed one becomes the default',
    'minimal',
    row(LEVELS, 'medium'),
    ['medium']
  ],
  ['no known default sends none', 'persistent', row(LEVELS), [undefined, undefined]],
  [
    'no known default can later send the opening effort, unsaved',
    'low',
    row(LEVELS),
    [undefined, 'low'],
    { last: 'persistent', saves: null }
  ],
  [
    'an effort only reported at opening becomes the default, unsaved',
    'persistent',
    row(LEVELS, 'medium'),
    ['medium'],
    { last: null, saves: null }
  ],
  ['a listed effort is kept', 'high', row(LEVELS, 'medium'), ['high']],
  ['an unlisted model keeps the effort', 'persistent', null, ['persistent']],
  ['reasoning off is kept', 'none', row(LEVELS, 'medium'), ['none']],
  [
    'the same model loses two levels between sparse sends',
    'high',
    row(['low', 'medium']),
    ['medium', 'low'],
    { from: MODEL, verified: true, saves: 'medium' }
  ],
  [
    'a withdrawn opening effort stays unsaved',
    'high',
    row(['low']),
    ['low'],
    { from: MODEL, verified: true, last: null, saves: null }
  ],
  ['no revival', 'high', row(['high']), [undefined], { from: MODEL, verified: true, last: 'low' }],
  ['the same model keeps it', 'persistent', row(LEVELS, 'medium'), ['persistent'], { from: MODEL }]
])('a message without an effort: %s', async (_name, opened, listed, runs, history = {}) => {
  const { from = 'earlier-model', last = opened, saves = runs.at(-1) } = history
  const { host, sent } = await codexHost(listed, { model: MODEL }, opened, history.verified)
  const session: CodexTurnHost = {
    ...host,
    reportedOptions: { model: from, effort: opened },
    appliedTurnOptions: { model: from, ...(last ? { effort: last } : {}) }
  }
  const picked = last ?? opened
  const unpicked: Record<string, string> = { model: MODEL }
  let chats: AgentSessionRecord[] = [unpicked, { ...unpicked, effort: picked }].map((options) => ({
    ...agentSessionRecordFixture(),
    options
  }))
  for (const effort of runs) {
    if (history.verified && sent.length) {
      const next = await codexHost(row(['low']), unpicked, opened, true)
      session.catalogAccess = next.host.catalogAccess
    }
    if (history.verified && last) {
      const before = session.appliedTurnOptions?.effort
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only catalog fields are read.
      const liveHost = session as unknown as CodexSession
      const live = await readLiveCodexSessionOptions(liveHost, undefined)
      expect(live.current.effort).toBe(effort)
      expect(session.appliedTurnOptions?.effort).toBe(before)
    }
    const executionOptions = { model: MODEL }
    const turnOptions = compileCodexMessageOptions(
      captureCodexMessageCompilerInputs(session),
      executionOptions
    )
    expect(turnOptions).toEqual({ model: MODEL })
    const outcome = await dispatchCodexTurn(
      session,
      {
        sessionId: chats[0].sessionId,
        clientMessageId: 'message',
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
        executionOptions,
        turnOptions
      },
      1000
    )
    // Codex echoed the message, so the next one does not wait for this turn to open.
    session.dispatchEchoes.settle('message')
    expect(sent.at(-1)?.params).not.toHaveProperty('effort')
    expect(sent.at(-1)?.params?.collaborationMode).toMatchObject({
      settings: { model: MODEL, reasoning_effort: effort ?? null }
    })
    expect(session.appliedTurnOptions?.effort).toBe(saves === null ? undefined : effort)
    chats = chats.map((record) =>
      recordAgentSessionRanOptions(record, {
        sessionId: record.sessionId,
        fence: record.lease.runtimeFence,
        model: MODEL,
        options: 'ranOptions' in outcome ? { ...outcome.ranOptions } : {},
        models: undefined,
        now: 3_000
      })
    )
  }
  expect(sent).toHaveLength(runs.length)
  expect(chats.map(({ options }) => options?.effort)).toEqual([saves ?? undefined, picked])
})

it.each<[Error, string | undefined]>([
  [new CodexAppServerRequestError('turn/start', -32602, 'refused'), 'high'],
  [new Error('transport lost'), undefined]
])('handles a withdrawn effort after %s', async (error, expected) => {
  const { host } = await codexHost(row(['medium']), { model: MODEL }, 'high', true)
  host.connection.request = async () => {
    throw error
  }
  const turn = startCodexTurn(host, {
    clientMessageId: 'failed',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
    turnOptions: { model: MODEL }
  })
  await expect(turn).rejects.toThrow(error.message)
  expect(host.appliedTurnOptions.effort).toBe(expected)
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

it.each([
  { chat: 'left Plan', picked: 'default', reported: 'plan', effort: 'high', sends: true },
  {
    chat: 'left Plan with an effort its model lacks',
    picked: 'default',
    reported: 'plan',
    effort: 'minimal',
    sends: true
  },
  {
    chat: 'was never in Plan',
    picked: 'default',
    reported: 'default',
    effort: 'high',
    sends: false
  },
  { chat: 'just picked Plan', picked: 'plan', reported: 'default', effort: 'high', sends: false },
  {
    chat: 'resumed on a Codex that does not name its mode',
    picked: 'default',
    reported: undefined,
    effort: 'high',
    sends: false
  }
] as const)('sends a goal the mode when its chat $chat: $sends', async (chat) => {
  const { picked, reported, effort, sends } = chat
  const saved = { model: MODEL, effort, interactionMode: picked } as const
  const { host, sent } = await codexHost(row(LEVELS), saved, 'high')
  const appliedSettings = new CodexAppliedSettings()
  const settings = { model: MODEL, effort: 'high' }
  appliedSettings.observe({
    ...settings,
    ...(reported ? { collaborationMode: { mode: reported } } : {})
  })
  const request = host.connection.request
  host.connection.request = async (method, params) => {
    if (method === 'thread/settings/update') {
      appliedSettings.observe({ ...settings, collaborationMode: params?.collaborationMode })
    }
    return request(method, params)
  }

  const changed = await changeCodexThreadGoalWithSettings(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a goal change reads only these session fields.
    { ...host, fence: 1, appliedSettings } as unknown as Parameters<
      typeof changeCodexThreadGoalWithSettings
    >[0],
    {
      sessionId: 'chat',
      fence: 1,
      change: { kind: 'status', status: 'active' },
      replacesGoal: false,
      executionOptions: saved
    },
    1000,
    () => true
  )

  expect(changed).toEqual({ ok: true })
  const update = {
    method: 'thread/settings/update',
    params: {
      threadId: 'thread',
      model: MODEL,
      ...(effort === 'high' ? { effort } : {}),
      collaborationMode: {
        mode: 'default',
        settings: {
          model: MODEL,
          reasoning_effort: effort === 'high' ? 'high' : null,
          developer_instructions: null
        }
      }
    }
  }
  expect(sent).toEqual([
    ...(sends ? [update] : []),
    {
      method: 'thread/goal/set',
      params: { threadId: 'thread', origin: 'user', status: 'active' }
    }
  ])
})

it('keeps a running Plan turn in Plan when a goal is set in Build, and the goal turn in Build', async () => {
  const build = { model: MODEL, effort: 'high', interactionMode: 'default' } as const
  const plan = { ...build, interactionMode: 'plan' } as const
  const { host } = await codexHost(row(LEVELS), plan, 'high')
  const settings = { model: MODEL, effort: 'high' }
  const appliedSettings = new CodexAppliedSettings()
  appliedSettings.observe({ ...settings, collaborationMode: { mode: 'plan' } })
  const request = host.connection.request
  const connection = {
    request: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'thread/settings/update') {
        appliedSettings.observe({ ...settings, collaborationMode: params?.collaborationMode })
      }
      return request(method, params)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a goal change and a turn boundary read only these session fields.
  const session = {
    ...host,
    connection,
    fence: 1,
    appliedSettings,
    activeTurnIds: new Set<string>()
  } as unknown as Parameters<typeof changeCodexThreadGoalWithSettings>[0]
  const notify = (method: string, params: Record<string, unknown>) =>
    translateCodexNotification({
      sessionId: 'chat',
      session,
      method,
      params: { threadId: 'thread', ...params },
      emit: () => ({ accepted: true })
    })
  const waitsForOwnTurn = (message: typeof build | typeof plan) =>
    structuredMessageSteeringOptionsDiffer(
      { kind: 'codex', compiler: captureCodexMessageCompilerInputs(session) },
      message
    )

  notify('turn/started', { turn: { id: 'plan-turn' } })
  await changeCodexThreadGoalWithSettings(
    session,
    {
      sessionId: 'chat',
      fence: 1,
      change: { kind: 'set', objective: 'ship it' },
      replacesGoal: false,
      executionOptions: build
    },
    1000,
    () => true
  )
  expect(waitsForOwnTurn(build)).toBe(true)
  expect(waitsForOwnTurn(plan)).toBe(false)

  notify('turn/completed', { turn: { id: 'plan-turn' } })
  notify('turn/started', { turn: { id: 'goal-turn' } })
  expect(waitsForOwnTurn(build)).toBe(false)
  expect(waitsForOwnTurn(plan)).toBe(true)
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

const EVERY_LEVEL = [...LEVELS, 'ultra', 'persistent']
const WITH_PERSISTENT = 'model-with-persistent'
const THIRD_MODEL = 'model-with-two-levels'
const WITHOUT_PERSISTENT = row([...LEVELS, 'ultra'], 'low')
const PICKED = { model: MODEL, effort: 'persistent' }

/** A chat with these saved options: its host's real answer and the picker state an app holds. */
async function savedCodexChat(
  options: Record<string, string>,
  launchArgsSetEffort?: (chat: { record: AgentSessionRecord }) => Promise<boolean>,
  listed = WITHOUT_PERSISTENT
) {
  const { models } = await listCodexModelPages(async () => ({
    data: [
      { model: WITH_PERSISTENT, ...row(EVERY_LEVEL, 'medium') },
      { model: MODEL, ...listed },
      { model: THIRD_MODEL, ...row(['low', 'medium'], 'medium') }
    ],
    nextCursor: null
  }))
  const chat: { record: AgentSessionRecord } = {
    record: { ...agentSessionRecordFixture(), provider: 'codex', options }
  }
  const { sessionId } = chat.record
  const session = {
    params: { provider: 'codex' },
    journal: {
      physicalCursor: () => ({ epoch: 'saved', sequence: 0 }),
      reads: {
        cursor: async () => null,
        usageLimitCut: async () => null,
        optionsContext: async () => ({ goalSource: { goal: null } })
      }
    }
  }
  const agents = {
    definition: () => CODEX_STRUCTURED_AGENT,
    capabilities: () => CODEX_STRUCTURED_AGENT.capabilities
  }
  const context = {
    serialize: async () => ({ options: null }),
    conversation: async () => session,
    deps: {
      adapter: {},
      agents,
      store: { getConversation: () => chat.record, getRecord: () => chat.record },
      modelCatalog: {
        captureRead: () => undefined,
        read: async () => ({ origin: 'probe', fetchedAt: 0, models })
      },
      ...(launchArgsSetEffort ? { launchArgsSetEffort: () => launchArgsSetEffort(chat) } : {})
    }
  }
  const answer = await readStructuredAgentSessionOptions(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a chat at rest reads only these members.
    context as unknown as Parameters<typeof readStructuredAgentSessionOptions>[0],
    sessionId,
    IN_PROCESS_OPTIONS_READER
  )
  const seed = structuredAgentSessionSeedCatalog('codex')
  const state = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('codex', seed),
    seed,
    answer
  )
  return { agents, answer, chat, models, state }
}

it.each<
  [
    name: string,
    saved: Record<string, string>,
    launchArgs: (() => Promise<boolean>) | undefined,
    sends: string | undefined,
    runs: string,
    listed?: ReturnType<typeof row>
  ]
>([
  ['no saved level sends none', { model: MODEL }, undefined, undefined, 'xhigh'],
  [
    'a level the model has is sent, without reading the launch arguments',
    PICKED,
    () => {
      throw new Error('launch arguments were read')
    },
    'persistent',
    'persistent',
    row(EVERY_LEVEL, 'medium')
  ],
  [
    'reasoning off, which no model lists, is left as it is',
    { model: MODEL, effort: 'none' },
    async () => false,
    undefined,
    'none'
  ],
  ['a level the model lacks sends its default', PICKED, async () => false, 'low', 'low'],
  ['a level in the launch arguments sends none', PICKED, async () => true, undefined, 'xhigh'],
  [
    'launch arguments that cannot be read send none',
    PICKED,
    async () => {
      throw new Error('Arguments are invalid')
    },
    undefined,
    'xhigh'
  ]
])('a first message: %s', async (_name, saved, launchArgs, sends, runs, listed) => {
  const { agents, chat, state } = await savedCodexChat(saved, launchArgs, listed)
  const { selection } = structuredAgentSessionMessageSendControl(
    structuredAgentSessionOptionView(state, undefined, {}),
    false
  )
  expect(selection).toMatchObject({ model: MODEL })
  expect(selection?.effort).toBe(sends)

  const captured = captureStructuredExecutionOptions(
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the capture reads only the definition.
      agents: agents as unknown as Parameters<
        typeof captureStructuredExecutionOptions
      >[0]['agents'],
      agent: 'codex',
      persistedOptions: chat.record.options
    },
    undefined,
    selection
  )
  if ('refusal' in captured) {
    throw new Error('the message was refused')
  }
  // The thread opened at the level in the user's own settings.
  const { host, sent } = await codexHost(
    listed ?? WITHOUT_PERSISTENT,
    saved,
    saved.effort === 'none' ? 'none' : 'xhigh'
  )
  const outcome = await dispatchCodexTurn(
    host,
    {
      sessionId: chat.record.sessionId,
      clientMessageId: 'first',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'go' }] },
      executionOptions: captured.options,
      turnOptions: compileCodexMessageOptions(
        captureCodexMessageCompilerInputs(host),
        captured.options
      )
    },
    1000
  )
  expect(sent.at(-1)?.params?.collaborationMode).toMatchObject({
    settings: { model: MODEL, reasoning_effort: runs }
  })
  const ran = recordAgentSessionRanOptions(chat.record, {
    sessionId: chat.record.sessionId,
    fence: chat.record.lease.runtimeFence,
    model: MODEL,
    options: 'ranOptions' in outcome ? { ...outcome.ranOptions } : {},
    models: undefined,
    now: 3_000
  })
  expect(ran.options?.effort).toBe(saved.effort ?? runs)
})

it('answers with the chat as it is once the launch arguments are read', async () => {
  const { answer } = await savedCodexChat(PICKED, async (chat) => {
    await Promise.resolve()
    chat.record = {
      ...chat.record,
      options: { ...PICKED, model: WITH_PERSISTENT },
      permissionMode: 'full-access'
    }
    return false
  })

  expect(answer.current).toMatchObject({
    model: WITH_PERSISTENT,
    effort: 'persistent',
    permissionMode: 'full-access',
    acceptedInputSources: { model: 'saved', effort: 'saved' }
  })
})

/** The desktop picker's own click on that chat, with `reply` as the host's answer to each write. */
async function codexPicker(
  options: Record<string, string>,
  reply: (operation: SelectionOperation) => Promise<SelectionOutcome>,
  hasStatus = true,
  launchArgsSetEffort = false
) {
  const { chat, models, state } = await savedCodexChat(options, async () => launchArgsSetEffort)
  const controller = createStructuredSessionSelectionController(() => {})
  const writes: Record<string, string> = {}
  const view = () => structuredAgentSessionOptionView(state, undefined, controller.overlay())
  const rows = () => structuredAgentSessionShownSnapshot(view())
  const context = () => ({
    controller,
    record: state.record,
    view: view(),
    snapshot: rows(),
    savedEffort: () => (hasStatus ? chat.record.options?.effort : undefined),
    ready: true,
    providerStarting: false,
    existingChat: true,
    isCurrentContext: () => true,
    flush: () =>
      controller.flush(async (operation) => {
        writes[operation.key] = operation.value
        const outcome = await reply(operation)
        if (outcome.kind === 'accepted') {
          chat.record = pickAgentSessionOption(chat.record, {
            sessionId: chat.record.sessionId,
            fence: chat.record.lease.runtimeFence,
            key: operation.key,
            value: operation.value,
            models: undefined,
            now: 3_000
          })
        }
        return outcome
      }),
    revalidate: () => {},
    revalidateOn: 'settled' as const
  })
  const writer = createStructuredAgentSessionOptionsWriteOwner(context)
  const entry: AgentPickerEntry = {
    agent: 'codex',
    label: 'Codex',
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: { origin: 'probe', fetchedAt: 0, models },
    catalogRead: 'settled'
  }
  return {
    writes,
    savedEffort: () => chat.record.options?.effort,
    pickEffort: (effort: string) => writer.setOption('effort', effort),
    /** A phone saves only the model; the desktop picker may add a level of its own. */
    pickModelOnPhone: (model: string) => writer.setOption('model', model),
    pickModel: async (model: string) => {
      const live = rows()
      const current = live.find((option) => option.id === 'model')
      if (!current) {
        throw new Error('the picker shows no model')
      }
      const draft = applyAgentPickerEdit(
        entry,
        {
          agent: 'codex',
          surface: 'chat',
          choices: {
            model: options.model,
            options: options.effort ? { effort: options.effort } : {}
          }
        },
        { kind: 'choice', patch: { model } }
      )
      const picks = { model, ...codexLiveSwitchDefaults(entry, draft, current, live) }
      await Promise.all(Object.entries(picks).map(([id, value]) => writer.setOption(id, value)))
    },
    shows: () =>
      Object.fromEntries(
        rows()
          .filter(({ id }) => id === 'model' || id === 'effort')
          .map(({ id, kind }) => [id, kind.currentValue])
      ),
    sends: () => {
      const { selection } = structuredAgentSessionMessageSendControl(view(), false)
      return { model: selection?.model, effort: selection?.effort }
    }
  }
}

const unanswered = () => new Promise<SelectionOutcome>(() => {})
const accepted = async (operation: SelectionOperation) =>
  acceptedStructuredSessionSelectionOutcome(operation)

it.each<
  [
    name: string,
    saved: Record<string, string>,
    model: string,
    effort: string,
    writes: Record<string, string>
  ]
>([
  [
    'a model without the saved level shows its default',
    { ...PICKED, model: WITH_PERSISTENT },
    MODEL,
    'low',
    { model: MODEL }
  ],
  [
    'a model with the saved level shows it',
    PICKED,
    WITH_PERSISTENT,
    'persistent',
    { model: WITH_PERSISTENT }
  ],
  // Saving only the model would run the level in the user's own settings instead (#65457).
  [
    'a chat with no saved level saves the default',
    { model: WITH_PERSISTENT },
    MODEL,
    'low',
    { model: MODEL, effort: 'low' }
  ]
])('before the host answers a model click, %s', async (_name, saved, model, effort, writes) => {
  const picker = await codexPicker(saved, unanswered)

  void picker.pickModel(model)

  expect(picker.shows()).toEqual({ model, effort })
  expect(picker.sends()).toEqual({ model, effort })
  expect(picker.writes).toEqual(writes)
})

it('goes back to the level shown before a refused model click', async () => {
  const picker = await codexPicker(PICKED, async () => ({ kind: 'refused' }))

  await picker.pickModel(WITH_PERSISTENT)

  expect(picker.shows()).toEqual({ model: MODEL, effort: 'low' })
  expect(picker.sends()).toEqual({ model: MODEL, effort: 'low' })
  expect(picker.savedEffort()).toBe('persistent')
})

it('keeps a level picked after a model click', async () => {
  const picker = await codexPicker(PICKED, accepted)

  await picker.pickModel(WITH_PERSISTENT)
  await picker.pickEffort('high')

  expect(picker.shows()).toEqual({ model: WITH_PERSISTENT, effort: 'high' })
  expect(picker.sends()).toEqual({ model: WITH_PERSISTENT, effort: 'high' })
  expect(picker.savedEffort()).toBe('high')
})

it('keeps the saved level when the chat status is missing', async () => {
  const picker = await codexPicker(PICKED, accepted, false)

  await picker.pickModel(WITH_PERSISTENT)

  expect(picker.writes).toEqual({ model: WITH_PERSISTENT })
  expect(picker.savedEffort()).toBe('persistent')
})

it('adds no level to a model click while reasoning is off', async () => {
  const picker = await codexPicker({ model: WITH_PERSISTENT, effort: 'none' }, unanswered)

  void picker.pickModelOnPhone(MODEL)

  expect(picker.sends()).toEqual({ model: MODEL, effort: undefined })
  expect(picker.writes).toEqual({ model: MODEL })
})

it('adds no default to a model click while the launch arguments set a level', async () => {
  const picker = await codexPicker(PICKED, unanswered, true, true)

  void picker.pickModelOnPhone(THIRD_MODEL)

  expect(picker.sends()).toEqual({ model: THIRD_MODEL, effort: undefined })
  expect(picker.writes).toEqual({ model: THIRD_MODEL })
})
