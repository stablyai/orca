import { assert, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { openKeptCodexState } from './codex-kept-snapshot'
import { spawnOf } from './codex-kept-spawns'
import {
  chat,
  SESSION,
  STARTED_AT,
  THREAD,
  turn
} from './codex-thread-catch-up-contract-test-fixture'

type Chat = Awaited<ReturnType<typeof chat>>

it('commits a split history page in order only if both halves still match discovery', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  let changed = true
  const connection = {
    request: async (method: string, params?: Record<string, unknown>) => {
      const full = params?.itemsView === 'full'
      if (params?.limit !== 1) {
        if (full) {
          throw new CodexAppServerFrameSizeError(method, 200, 150)
        }
        return { data: [turn(1, 'summary'), turn(0, 'summary')], nextCursor: null }
      }
      if (params.cursor === 'older') {
        return { data: [turn(0)], nextCursor: null }
      }
      const newer = full ? turn(changed ? 2 : 1) : turn(1, 'summary')
      return { data: [newer], nextCursor: 'older' }
    }
  }
  await c.open([], { connection })
  expect(await c.texts()).toEqual([])

  changed = false
  await c.open([], { connection })
  await c.reopen()
  expect(await c.texts()).toEqual([
    'user:ask 0',
    'assistant:answer 0',
    'user:ask 1',
    'assistant:answer 1'
  ])
})

const FILE_IMAGE = { type: 'image', fileId: 'file-synthetic-example' }
const UNAVAILABLE_IMAGE = { type: 'image-ref' }

function imageTurn(content: Record<string, unknown>[]) {
  const items = [
    { type: 'userMessage', id: 'u-0', content },
    { type: 'agentMessage', id: 'a-0', text: 'answer 0' }
  ]
  return { ...turn(0), items }
}

async function userBlocks(c: Chat) {
  return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
    body.kind === 'message' && body.role === 'user' ? [body.blocks] : []
  )
}

it.each([
  { name: 'alone', content: [FILE_IMAGE], blocks: [UNAVAILABLE_IMAGE] },
  {
    name: 'after text',
    content: [{ type: 'text', text: 'look' }, FILE_IMAGE],
    blocks: [{ type: 'text', text: 'look' }, UNAVAILABLE_IMAGE]
  },
  {
    name: 'beside images Orca can load',
    content: [
      { ...FILE_IMAGE, url: 'https://example.com/a.png' },
      { type: 'localImage', path: '/tmp/b.png' },
      { ...FILE_IMAGE, url: null },
      { ...FILE_IMAGE, url: '' }
    ],
    blocks: [
      { type: 'image-ref', url: 'https://example.com/a.png' },
      { type: 'image-ref', path: '/tmp/b.png' },
      UNAVAILABLE_IMAGE,
      UNAVAILABLE_IMAGE
    ]
  }
])('keeps a user image known only by its Codex file id: $name', async ({ content, blocks }) => {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([imageTurn(content)])
  await c.reopen()
  await c.open([imageTurn(content)])
  expect(await userBlocks(c)).toEqual([blocks])
  expect(JSON.stringify(await readTestJournalItems(c.journal))).not.toContain(FILE_IMAGE.fileId)
})

it.each([
  { name: 'before its reply', items: [{ type: 'agentMessage', id: 'a-0', text: 'answer 0' }] },
  { name: 'without a reply', items: [] }
])(
  'never adds an image-only prompt an older Orca skipped below what followed it: $name',
  async ({ items }) => {
    const promptTurn = (content: Record<string, unknown>[], later: Record<string, unknown>[]) => ({
      ...turn(0),
      items: [{ type: 'userMessage', id: 'u-0', content }, ...items, ...later]
    })
    const c = await chat({ now: 1_700_000_000_000 })
    // An older Orca saved the turn, but no row for its file-backed image.
    await c.open([promptTurn([], []), turn(1)])
    await c.reopen()
    const saved = await c.texts()
    const missed = { type: 'agentMessage', id: 'a-late', text: 'late reply' }
    const turns = [promptTurn([FILE_IMAGE], [missed]), turn(1), turn(2)]
    await c.open(turns, { returnedTurns: turns })
    expect(await c.texts()).toEqual([
      ...saved,
      '(continued-outside)',
      'assistant:late reply',
      'user:ask 2',
      'assistant:answer 2'
    ])
  }
)

const COMMAND = {
  type: 'commandExecution',
  id: 'cmd-1',
  command: 'ls',
  cwd: '/w',
  status: 'completed'
}

/** Streams `turn-0` live until its reply holds `partial`, then stops listening. */
async function streamRunningTurn(
  c: Chat,
  clock: { now: number },
  partial: string,
  completes = false,
  /** The turn that also ran `cmd-1` to its end. */
  commandTurnId?: string,
  /** `cmd-1` was still running when the session ended. */
  commandCut = false
) {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'ask 0' }]
  }
  const clientMessageId = 'send-0'
  await c.journal.appendSubmission({
    clientMessageId,
    body,
    payloadFingerprint: agentSessionSendBodyFingerprint(SESSION, body),
    fence: 1,
    handoverRecorded: true
  })
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD,
    now: () => clock.now
  })
  const send = (method: string, params: Record<string, unknown>) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method,
      params: { threadId: THREAD, ...params }
    })
  const turnId = 'turn-0'
  send('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt: STARTED_AT } })
  const prompt = { type: 'userMessage', id: 'u-0', clientId: clientMessageId, content: body.blocks }
  send('item/started', { turnId, item: prompt })
  send('item/completed', { turnId, item: prompt })
  await c.journal.resolveDispatch({
    clientMessageId,
    fence: 1,
    state: 'accepted',
    providerIdentity: { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 }
  })
  const reply = { type: 'agentMessage', id: 'a-0', text: '' }
  send('item/started', { turnId, item: reply })
  send('item/agentMessage/delta', { turnId, itemId: reply.id, delta: partial })
  if (completes) {
    send('item/completed', { turnId, item: { ...reply, text: partial } })
  }
  if (commandTurnId) {
    send('item/completed', { turnId: commandTurnId, item: COMMAND })
  }
  if (commandCut) {
    send('item/started', { turnId, item: { ...COMMAND, status: 'inProgress' } })
    translator.handle({ type: 'ended', sessionId: SESSION, reason: 'exited' })
  }
  translator.flush()
  await c.deferred.drained()
  translator.dispose()
  return { prompt, reply }
}

it('settles a streamed running reply only from a terminal Codex history turn', async () => {
  const clock = { now: STARTED_AT * 1000 + 125 }
  const c = await chat(clock)
  const { prompt, reply } = await streamRunningTurn(c, clock, 'answer so')
  clock.now += 60_000

  // An in-progress snapshot may lag the streamed text, so it must not shorten it.
  const running = { ...turn(0), status: 'inProgress', completedAt: undefined }
  await c.open([{ ...running, items: [prompt, { ...reply, text: 'answer' }] }], {
    liveTurns: true
  })
  expect(await c.texts()).toEqual(['user:ask 0', 'assistant:answer so'])

  // Codex 0.154 reports completion on the turn without a timestamp on the message.
  const completed = { ...turn(0), items: [prompt, { ...reply, text: 'answer 0' }] }
  await c.open([completed], { liveTurns: true })
  await c.reopen()
  await c.open([completed], { liveTurns: true })
  expect(await c.texts()).toEqual(['user:ask 0', 'assistant:answer 0'])
})

type KeptInput = Parameters<typeof openKeptCodexState>[0]
type KeptRequest = KeptInput['connection']['request']

/** Reopens the kept agent on a shared server that reads `turns`; returns its translator. */
async function reopenKept(
  c: Chat,
  turns: unknown[],
  request: KeptRequest = async () => ({
    data: turns,
    nextCursor: null
  }),
  options: Partial<Pick<KeptInput, 'savedHelpers' | 'signal' | 'onError'>> & {
    keep?: () => Promise<void>
  } = {}
) {
  const { keep, ...input } = options
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  await openKeptCodexState({
    connection: {
      request,
      relay: {
        reattached: false,
        rebuilt: true,
        ownServer: false,
        releaseOutput: async () => {},
        endedWork: () => undefined,
        openWork: () => undefined,
        ...(keep ? { keep } : {})
      }
    },
    translator,
    chatKey: SESSION,
    threadId: THREAD,
    journal: c.journal,
    timeoutMs: 5_000,
    onError: (_threadId, error) => {
      throw error
    },
    ...input
  })
  const complete = (turnId: string, item: unknown) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method: 'item/completed',
      params: { threadId: THREAD, turnId, item }
    })
  return { translator, complete }
}

async function toolRows(c: Chat) {
  return (await readTestJournalItems(c.journal)).flatMap(({ body }) =>
    body.kind === 'tool-call' ? [[JSON.stringify(body.input), body.state]] : []
  )
}

it('updates backfilled history tool rows in place when they finish between catch-up and shared-server reopen', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const runningCmd = {
    type: 'commandExecution',
    id: 'cmd-race',
    command: 'echo hi',
    cwd: '/w',
    status: 'inProgress'
  }
  const completedCmd = {
    ...runningCmd,
    status: 'completed',
    aggregatedOutput: 'hi\n',
    exitCode: 0
  }
  const runningMcp = {
    type: 'mcpToolCall',
    id: 'mcp-race',
    server: 'github',
    tool: 'get_issue',
    arguments: { number: 56028 },
    status: 'inProgress'
  }
  const completedMcp = {
    ...runningMcp,
    status: 'completed',
    result: { content: [{ type: 'text', text: 'ok' }] }
  }

  const runningTurn = {
    id: 'turn-live',
    status: 'inProgress',
    itemsView: 'full',
    startedAt: 1_700_000_000,
    items: [runningCmd, runningMcp]
  }
  await c.open([runningTurn], { liveTurns: true })

  const completedTurn = {
    ...runningTurn,
    items: [completedCmd, completedMcp]
  }
  const { translator, complete } = await reopenKept(c, [completedTurn])
  complete('turn-live', completedCmd)
  complete('turn-live', completedMcp)
  translator.flush()
  await c.deferred.drained()

  expect(await toolRows(c)).toEqual([
    ['{"command":"echo hi","cwd":"/w"}', 'completed'],
    ['{"number":56028}', 'completed']
  ])
})

it('keeps a backfilled row to its own turn when Codex reuses a tool item id', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const call = (query: string, status: string) => ({
    type: 'mcpToolCall',
    id: 'call_0',
    server: 's',
    tool: 't',
    arguments: { query },
    status,
    ...(status === 'completed'
      ? { result: { content: [{ type: 'text', text: `out ${query}` }] } }
      : {})
  })
  const turnOf = (n: number, query: string) => ({
    id: `turn-${n}`,
    status: 'inProgress',
    itemsView: 'full',
    startedAt: 1_700_000_000 + n * 100,
    items: [call(query, 'inProgress')]
  })
  const turns = [turnOf(1, 'first'), turnOf(2, 'second')]
  await c.open(turns, { liveTurns: true })
  const { translator, complete } = await reopenKept(c, turns.toReversed())

  complete('turn-1', call('first', 'completed'))
  complete('turn-3', call('third', 'completed'))
  translator.flush()
  await c.deferred.drained()

  expect(await toolRows(c)).toEqual([
    ['{"query":"first"}', 'completed'],
    ['{"query":"second"}', 'running'],
    ['{"query":"third"}', 'completed']
  ])
})

it('restores the end of a long Codex page after a journal epoch change', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  await c.open([turn(0)])
  await c.replaceEpoch('legacy_import', [])
  const reasoning = (id: string) => ({ type: 'reasoning', id, summary: ['Thinking'] })
  const heavy = (index: number) => ({
    ...turn(index),
    items: Array.from({ length: 520 }, (_, i) => reasoning(`${index}-${i}`))
  })
  await c.open([heavy(1), heavy(2), turn(3)])
  const texts = await c.texts()
  expect(texts.filter((text) => text === 'reasoning:Thinking')).toHaveLength(1040)
  expect(texts.at(-1)).toBe('assistant:answer 3')
})

it('restores a large command output once, then picks up its late reply', async () => {
  const c = await chat({ now: 1_700_000_000_000 })
  const first = turn(0)
  assert(Array.isArray(first.items))
  const [user, reply] = first.items
  const command = {
    type: 'commandExecution',
    id: 'cmd-1',
    command: 'pnpm build',
    cwd: '/w',
    status: 'completed',
    exitCode: 0,
    aggregatedOutput: `${'a'.repeat(256 * 1024 - 1)}🌊${'b'.repeat(16 * 1024 * 1024)}end`
  }
  await c.open([{ ...first, status: 'inProgress', completedAt: null, items: [user, command] }], {
    liveTurns: true
  })
  await c.reopen()
  const tool = async () =>
    (await readTestJournalItems(c.journal)).find(({ body }) => body.kind === 'tool-call')
  const saved = await tool()
  assert(saved?.body.kind === 'tool-call')
  expect(saved.body.output).toMatchObject({
    truncated: true,
    byteLength: 17_039_366,
    digest: '047b861892ce2bef672ed29507de8b25423c6ffd75ea54029a914f4ed420fa78'
  })
  await c.open([{ ...first, items: [user, command, reply] }])
  expect((await c.texts()).at(-1)).toBe('assistant:answer 0')
  expect(await tool()).toEqual(saved)
})

it.each([
  ['every finished item is saved', true, [], null],
  ['a reply was cut while streaming', false, [], 'Missing saved item'],
  [
    'a reply finished unseen',
    true,
    [{ type: 'agentMessage', id: 'a-1', text: 'unseen' }],
    'Missing saved item'
  ],
  ['a command finished unseen', true, [COMMAND], 'Missing saved item'],
  ['a command saved in this turn', true, [COMMAND], null, 'turn-0'],
  [
    "a command finished unseen under an earlier one's id",
    true,
    [COMMAND],
    'Missing saved item',
    'turn-earlier'
  ],
  [
    'a command was saved as interrupted before it finished unseen',
    true,
    [COMMAND],
    'Missing saved item',
    undefined,
    true
  ],
  ['a reply was saved as ended without its last words', 'answ', [], 'Missing saved item'],
  [
    'a helper with a saved card',
    true,
    [{ type: 'subAgentActivity', id: 's-1', kind: 'started', agentThreadId: 'carded' }],
    null
  ],
  [
    'a helper started unseen',
    true,
    [{ type: 'subAgentActivity', id: 's-1', kind: 'started', agentThreadId: 'unseen' }],
    'Missing saved item'
  ]
])(
  'reattaches an oversized running turn on a shared server only without losing items: %s',
  async (_name, replySaved, unseen, failure, commandTurnId?: string, commandCut?: boolean) => {
    const clock = { now: STARTED_AT * 1000 + 125 }
    const c = await chat(clock)
    const { prompt, reply } = await streamRunningTurn(
      c,
      clock,
      typeof replySaved === 'string' ? replySaved : 'answer',
      replySaved !== false,
      commandTurnId,
      commandCut
    )
    const items = [prompt, { ...reply, text: replySaved ? 'answer' : 'answer 0' }, ...unseen]
    const header = { id: 'turn-0', status: 'inProgress', startedAt: STARTED_AT }
    const request: KeptRequest = async (method, params) => {
      if (method === 'thread/items/list') {
        return { data: items.map((item) => ({ turnId: 'turn-0', item })), nextCursor: null }
      }
      if (params?.itemsView === 'full') {
        throw new CodexAppServerFrameSizeError(method, 200, 150)
      }
      return { data: [header], nextCursor: null }
    }
    const reopened = reopenKept(c, [], request, { savedHelpers: new Set(['carded']) })
    await (failure ? expect(reopened).rejects.toThrow(failure) : reopened)
  }
)

it.each([
  ['a normal turn', false],
  ['an oversized turn', true]
])('leaves a kept agent for Stop to close when aborted while reading %s', async (_name, big) => {
  const c = await chat({ now: 1_700_000_000_000 })
  const abort = new AbortController()
  let kept = 0
  const request: KeptRequest = async (method, params) => {
    if (big && params?.itemsView === 'full') {
      throw new CodexAppServerFrameSizeError(method, 200, 150)
    }
    abort.abort(new Error('stopped while starting'))
    return { data: [turn(0)], nextCursor: null }
  }
  const keep = async () => void kept++
  await expect(
    reopenKept(c, [], request, { signal: abort.signal, keep, onError: () => {} })
  ).rejects.toThrow('stopped while starting')
  expect(kept).toBe(0)
})

it('catches up a forked thread without duplicating prior-thread turns, updates a running command in place, and rewinds pre-fork turns', async () => {
  const clock = { now: STARTED_AT * 1000 + 125 }
  const c = await chat(clock)
  const FORK = 'thread-forked'
  // Turn 0 saved under original THREAD with a running command and in-progress status.
  const t0Base = turn(0)
  const t0Items = Array.isArray(t0Base.items) ? t0Base.items : []
  await c.open(
    [
      {
        ...t0Base,
        status: 'inProgress',
        completedAt: undefined,
        items: [...t0Items, { ...COMMAND, status: 'inProgress' }]
      }
    ],
    { liveTurns: true }
  )
  expect(await toolRows(c)).toEqual([['{"command":"ls","cwd":"/w"}', 'running']])

  const t0Settled: Record<string, unknown> = { ...t0Base, items: [...t0Items, COMMAND] }
  const t1Outside = turn(1)
  const { catchUpCodexThread } = await import('./codex-structured-thread-catch-up')
  const connection = {
    request: async (_method: string, params?: Record<string, unknown>) => ({
      data:
        params?.itemsView === 'summary'
          ? [
              {
                id: t1Outside.id,
                status: t1Outside.status,
                startedAt: t1Outside.startedAt,
                items: []
              },
              {
                id: t0Settled.id,
                status: t0Settled.status,
                startedAt: t0Settled.startedAt,
                items: []
              }
            ]
          : [t1Outside, t0Settled],
      nextCursor: null
    })
  }
  await catchUpCodexThread({
    connection,
    threadId: FORK,
    lineageThreadIds: [FORK, THREAD],
    paginate: true,
    sessionId: SESSION,
    sink: c.deferred.sink
  })
  const items = await readTestJournalItems(c.journal)
  const messages = items.flatMap((i) =>
    i.body.kind === 'message'
      ? [`${i.body.role}:${i.body.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('')}`]
      : []
  )
  expect(messages).toEqual(['user:ask 0', 'assistant:answer 0', 'user:ask 1', 'assistant:answer 1'])
  expect(await toolRows(c)).toEqual([['{"command":"ls","cwd":"/w"}', 'completed']])

  // A rebuilt server reads settled inherited turns again for the helpers they spawned.
  const spawn = spawnOf(THREAD, 'helper-1', null).item
  const turns = [turn(2), t1Outside, { ...t0Settled, items: [...t0Items, COMMAND, spawn] }]
  const spawned: string[] = []
  await catchUpCodexThread({
    connection: {
      request: async (_method: string, params?: Record<string, unknown>) => ({
        data: turns.map((t) => (params?.itemsView === 'summary' ? { ...t, items: [] } : t)),
        nextCursor: null
      })
    },
    threadId: FORK,
    lineageThreadIds: [FORK, THREAD],
    paginate: true,
    sessionId: SESSION,
    sink: c.deferred.sink,
    onSpawn: (child, turnId) => spawned.push(`${turnId}:${child}`)
  })
  expect(spawned).toEqual(['turn-0:helper-1'])

  // Rewind planner accepts both pre-fork (THREAD) and post-fork (FORK) messages and retains THREAD turn-0.
  const firstPostForkUser = items.find(
    (i) =>
      i.body.kind === 'message' &&
      i.body.role === 'user' &&
      i.body.blocks.some((b) => b.type === 'text' && b.text === 'ask 1')
  )
  assert(firstPostForkUser)
  const cut = await c.journal.reads.rewindCut({
    itemId: firstPostForkUser.itemId,
    provider: 'codex',
    nativeId: FORK,
    lineageIds: [FORK, THREAD]
  })
  expect(cut).toMatchObject({ beforeTurnId: 'turn-1', keptTurnId: 'turn-0' })
  const preForkUser = items.find(
    (i) =>
      i.body.kind === 'message' &&
      i.body.role === 'user' &&
      i.body.blocks.some((b) => b.type === 'text' && b.text === 'ask 0')
  )
  assert(preForkUser)
  const preForkCut = await c.journal.reads.rewindCut({
    itemId: preForkUser.itemId,
    provider: 'codex',
    nativeId: FORK,
    lineageIds: [FORK, THREAD]
  })
  expect(preForkCut).toMatchObject({ beforeTurnId: 'turn-0', keptTurnId: null })
})
