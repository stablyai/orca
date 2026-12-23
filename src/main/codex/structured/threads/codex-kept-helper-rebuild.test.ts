import { expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { readTestJournalItems } from '../../../native-chat/agent-session-journal/journal-observation.test-support'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import { catchUpCodexThread } from './codex-structured-thread-catch-up'
import {
  chat,
  codexWith,
  SESSION,
  STARTED_AT,
  THREAD
} from './codex-thread-catch-up-contract-test-fixture'
import { rebuildKeptCodexHelpers } from './codex-kept-helper-rebuild'
import type { KeptCodexHelperLeads } from './codex-kept-reopen'
import { spawnOf } from './codex-kept-spawns'
import type { CodexHistoryHelper } from '../../history/journal-views/codex-history-helper-import'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { codexTurnLifecycleIdentity } from '../journal/codex-structured-journal-translation-turns'

const command = (id: string, status: string, output?: string) => ({
  type: 'commandExecution',
  id,
  command: `run ${id}`,
  cwd: '/w',
  status,
  ...(output === undefined ? {} : { aggregatedOutput: output, exitCode: 0 })
})

it("rebuilds a helper's commands that ended while no app was attached onto their own rows", async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const translator = createCodexJournalTranslator({
    sink: c.deferred.sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD
  })
  const send = (threadId: string, method: string, params: Record<string, unknown>) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId,
      method,
      params: { threadId, ...params }
    })
  // Live before the quit: each helper's command was running.
  for (const [helper, turnId, id] of [
    ['helper-a', 'a-1', 'cmd-a'],
    ['helper-b', 'b-1', 'cmd-b']
  ] as const) {
    send(helper, 'turn/started', { turn: { id: turnId, status: 'inProgress' } })
    send(helper, 'item/started', { turnId, item: command(id, 'inProgress') })
  }
  translator.flush()
  await c.deferred.drained()

  const rebuild = (threadId: string, turns: Record<string, unknown>[]) => {
    const helper: CodexHistoryHelper = {
      turnScope: () => AGENT_JOURNAL_THREAD_SCOPE,
      linkage: () => ({ agentId: threadId, producerKind: 'agent' })
    }
    return catchUpCodexThread({
      connection: codexWith(turns),
      threadId,
      sessionId: SESSION,
      sink: c.deferred.sink,
      liveTurns: true,
      helper
    }).then(() => c.deferred.drained())
  }
  const turn = (id: string, status: string, items: unknown[]) => ({
    id,
    status,
    itemsView: 'full',
    startedAt: 1_700_000_000,
    items
  })
  // Case 1: an earlier turn's background command ended after the helper moved on.
  await rebuild('helper-a', [
    turn('a-1', 'completed', [command('cmd-a', 'completed', 'a done\n')]),
    turn('a-2', 'completed', [{ type: 'agentMessage', id: 'm-a', text: 'next' }])
  ])
  // Case 2: a command ended inside a turn Codex still runs.
  await rebuild('helper-b', [
    turn('b-1', 'inProgress', [command('cmd-b', 'completed', 'b done\n')])
  ])

  const items = await readTestJournalItems(c.journal)
  for (const [helper, id, output] of [
    ['helper-a', 'cmd-a', 'a done'],
    ['helper-b', 'cmd-b', 'b done']
  ]) {
    const rows = items.filter(
      (item) => item.body.kind === 'tool-call' && JSON.stringify(item.body).includes(`run ${id}`)
    )
    // One row, the live one, now finished with its output, still the helper's.
    expect(rows).toHaveLength(1)
    expect(rows[0]!.agentId).toBe(helper)
    expect(rows[0]!.body.kind === 'tool-call' && rows[0]!.body.state).not.toBe('running')
    expect(JSON.stringify(rows[0]!.body)).toContain(output)
  }
  // A helper's turns have no rows of their own in the chat's timeline.
  expect(items.filter((item) => item.body.kind === 'turn')).toEqual([])
  expect(items.find((item) => JSON.stringify(item.body).includes('next'))?.agentId).toBe('helper-a')

  // A later reopen that only adds to a helper's turn writes it, never taken for the last import.
  const message = (id: string, text: string) => ({ type: 'agentMessage', id, text })
  await rebuild('helper-c', [turn('c-1', 'inProgress', [message('m-c1', 'commentary')])])
  await rebuild('helper-c', [
    turn('c-1', 'inProgress', [message('m-c1', 'commentary'), message('m-c2', 'final answer')])
  ])
  const later = await readTestJournalItems(c.journal)
  expect(later.some((item) => JSON.stringify(item.body).includes('final answer'))).toBe(true)

  // An older turn backfilled after a newer one's saved rows never makes the newer one read settled.
  const older = turn('d-1', 'completed', [message('m-d1', 'older answer')])
  await rebuild('helper-d', [turn('d-2', 'inProgress', [message('m-d2', 'working on it')])])
  await rebuild('helper-d', [older, turn('d-2', 'inProgress', [message('m-d2', 'working on it')])])
  await rebuild('helper-d', [
    older,
    turn('d-2', 'completed', [message('m-d2', 'working on it'), message('m-d3', 'its result')]),
    turn('d-3', 'inProgress', [message('m-d4', 'a follow-up')])
  ])
  const last = await readTestJournalItems(c.journal)
  expect(last.some((item) => JSON.stringify(item.body).includes('its result'))).toBe(true)
})

it('reattaches a saved retry’s helper after restart when both turns started in the same second', async () => {
  const c = await chat({ now: (STARTED_AT + 10) * 1000 })
  const turn = { itemsView: 'full', startedAt: STARTED_AT }
  const leads: KeptCodexHelperLeads = { spawned: new Map(), working: new Map() }
  const prompt = (id: string) => ({
    type: 'userMessage',
    id,
    content: [{ type: 'text', text: 'Check this' }]
  })
  const spawn = spawnOf(THREAD, 'helper').item
  const turns = [
    { ...turn, id: 'failed', status: 'failed', items: [prompt('first')] },
    { ...turn, id: 'retry', status: 'completed', items: [prompt('second'), spawn] }
  ]
  const reopen = () =>
    c.open(turns, {
      liveTurns: true,
      onTurnIds: (turnIds, turnStarts) => Object.assign(leads, { turnIds, turnStarts }),
      onSpawn: (child, turnId, item) => leads.spawned.set(child, { threadId: THREAD, turnId, item })
    })
  await reopen()
  leads.spawned.clear()
  await c.reopen()
  await reopen()
  await rebuildKeptCodexHelpers({
    connection: { request: async () => ({ data: [], nextCursor: null }) },
    sessionId: SESSION,
    primaryThreadId: THREAD,
    primaryTurnIds: leads.turnIds,
    primaryTurnStarts: leads.turnStarts,
    spawned: leads.spawned,
    working: leads.working,
    followed: [],
    catchUp: (threadId, helper) =>
      catchUpCodexThread({
        connection: codexWith([
          {
            id: 'child-turn',
            itemsView: 'full',
            status: 'completed',
            startedAt: STARTED_AT + 2,
            items: [{ type: 'agentMessage', id: 'answer', text: 'Checked' }]
          }
        ]),
        threadId,
        sessionId: SESSION,
        sink: c.deferred.sink,
        helper,
        liveTurns: true
      }),
    onError: (_, error) => {
      throw error
    }
  })
  await c.reopen()
  const reply = (await readTestJournalItems(c.journal)).find(
    (row) => row.agentId === 'helper' && row.body.kind === 'message'
  )
  expect(reply?.turnScope).toEqual({
    kind: 'turn',
    turnItemId: agentJournalItemKey(codexTurnLifecycleIdentity(SESSION, 'retry'))
  })
})

it('claims and rebuilds every helper of the tree, each under the parent that spawned it', async () => {
  const claimed: string[] = []
  const rebuilt: { threadId: string; parent: string | undefined }[] = []
  const inherited = new Map<string, string[]>()
  const scopes = new Map<string, unknown[]>()
  const spawn = (child: string) => ({
    type: 'collabAgentToolCall',
    id: `spawn-${child}`,
    tool: 'spawnAgent',
    status: 'completed',
    receiverThreadIds: [child]
  })
  const connection = {
    request: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'thread/loaded/list') {
        return { data: ['helper-nested', 'other-chat'], nextCursor: null }
      }
      // The nested helper's metadata can't be read: only its parent's history names its parent.
      throw new Error(`${method} ${String(params?.threadId)} failed`)
    },
    relay: {
      reattached: false,
      ownServer: false,
      releaseOutput: () => {},
      endedWork: () => undefined,
      openWork: () => undefined,
      claimHelper: (threadId: string) => {
        claimed.push(threadId)
        return true
      },
      heldByOther: (threadId: string) => threadId === 'other-chat'
    }
  }
  const { helpers, spawns, unrebuilt } = await rebuildKeptCodexHelpers({
    connection,
    sessionId: SESSION,
    primaryThreadId: THREAD,
    spawned: new Map([['helper-a', { threadId: THREAD, turnId: 't-1', item: spawn('helper-a') }]]),
    followed: [],
    // Case 3: spawned only in an older turn catch-up doesn't reread; its saved card still works.
    working: new Map([['helper-old', null]]),
    primaryTurnIds: ['t-1', 't-2'],
    primaryTurnStarts: new Map([
      ['t-1', 100],
      ['t-2', 200]
    ]),
    catchUp: async (threadId, helper, onSpawn, onTurnIds) => {
      rebuilt.push({ threadId, parent: helper.linkage('x').parentAgentId })
      scopes.set(threadId, [helper.turnScope(150), helper.turnScope(250)])
      inherited.set(threadId, [...(helper.inherited ?? [])])
      if (threadId === 'helper-a') {
        // Spawned with the chat's context: its history lists the chat's turn before its own.
        onTurnIds(['t-1', 't-2', 'ta-1'])
        onSpawn('helper-nested', 'ta-1', spawn('helper-nested'))
      }
      // Its import was skipped (timed out): it still needs the snapshot's settle.
      return threadId !== 'helper-old'
    },
    onError: () => {}
  })
  // Each is claimed so its later frames reach the chat; another chat's thread is left alone.
  expect(claimed).toEqual(['helper-a', 'helper-nested', 'helper-old'])
  expect(helpers).toEqual(claimed)
  // Parents first; case 4: the nested helper is filed under the helper that spawned it.
  expect(rebuilt).toEqual([
    { threadId: 'helper-a', parent: undefined },
    { threadId: 'helper-nested', parent: 'helper-a' },
    { threadId: 'helper-old', parent: undefined }
  ])
  expect([...unrebuilt]).toEqual(['helper-old'])
  // Each leaves out the turns its parent's history lists: copied context isn't its own work.
  expect(Object.fromEntries(inherited)).toEqual({
    'helper-a': ['t-1', 't-2'],
    'helper-nested': ['t-1', 't-2', 'ta-1'],
    'helper-old': ['t-1', 't-2']
  })
  // A helper turn's rows sit in the chat's turn running when it started (as live), so an Undo of
  // the chat's later turn takes the helper's work in it too.
  const turnKey = (turnId: string) =>
    agentJournalItemKey(codexTurnLifecycleIdentity(SESSION, turnId))
  expect(scopes.get('helper-nested')).toEqual([
    { kind: 'turn', turnItemId: turnKey('t-1') },
    { kind: 'turn', turnItemId: turnKey('t-2') }
  ])
  expect(spawns.map(({ threadId, item }) => [threadId, item.receiverThreadIds])).toEqual([
    [THREAD, ['helper-a']],
    [THREAD, ['helper-old']],
    ['helper-a', ['helper-nested']]
  ])
})

it('passes remaining rebuild budget to each helper catch-up and stops immediately on abort', async () => {
  let now = 10_000
  const dateNow = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const timeouts: [string, number][] = []
    const spawn = (child: string) => ({
      type: 'collabAgentToolCall',
      id: `spawn-${child}`,
      tool: 'spawnAgent',
      status: 'completed',
      receiverThreadIds: [child]
    })
    const loadedCalls: string[] = []
    const connection = {
      request: async (method: string) => {
        loadedCalls.push(method)
        return { data: [], nextCursor: null }
      }
    }
    const { helpers, unrebuilt } = await rebuildKeptCodexHelpers({
      connection,
      sessionId: SESSION,
      primaryThreadId: THREAD,
      spawned: new Map([
        ['h-1', { threadId: THREAD, turnId: 't-1', item: spawn('h-1') }],
        ['h-2', { threadId: THREAD, turnId: 't-1', item: spawn('h-2') }],
        ['h-3', { threadId: THREAD, turnId: 't-1', item: spawn('h-3') }]
      ]),
      followed: [],
      working: new Map(),
      primaryTurnIds: ['t-1'],
      rebuildBudgetMs: 1_000,
      catchUp: async (threadId, _helper, _onSpawn, _onTurnIds, timeoutMs) => {
        timeouts.push([threadId, timeoutMs])
        now += threadId === 'h-1' ? 700 : 400
        return true
      },
      onError: () => {}
    })
    expect(timeouts).toEqual([
      ['h-1', 1_000],
      ['h-2', 300]
    ])
    expect(helpers).toEqual(['h-1', 'h-2', 'h-3'])
    expect([...unrebuilt]).toEqual(['h-3'])

    // Aborting mid-rebuild stops later helpers and skips loaded-thread discovery.
    const controller = new AbortController()
    const seenAfterAbort: string[] = []
    loadedCalls.length = 0
    await rebuildKeptCodexHelpers({
      connection,
      sessionId: SESSION,
      primaryThreadId: THREAD,
      spawned: new Map([
        ['a-1', { threadId: THREAD, turnId: 't-1', item: spawn('a-1') }],
        ['a-2', { threadId: THREAD, turnId: 't-1', item: spawn('a-2') }]
      ]),
      followed: [],
      working: new Map(),
      hadHelpers: true,
      primaryTurnIds: ['t-1'],
      signal: controller.signal,
      catchUp: async (threadId) => {
        seenAfterAbort.push(threadId)
        controller.abort()
        return false
      },
      onError: () => {}
    })
    expect(seenAfterAbort).toEqual(['a-1'])
    expect(loadedCalls).toEqual([])

    // Aborting while loaded-thread paging is in flight stops the next page from being requested.
    const pageAbort = new AbortController()
    let loadedPages = 0
    await rebuildKeptCodexHelpers({
      connection: {
        request: async (method: string) => {
          if (method === 'thread/loaded/list') {
            loadedPages++
            pageAbort.abort()
            return { data: ['loaded-1'], nextCursor: 'page-2' }
          }
          return { thread: {} }
        }
      },
      sessionId: SESSION,
      primaryThreadId: THREAD,
      spawned: new Map(),
      followed: [],
      working: new Map(),
      hadHelpers: true,
      primaryTurnIds: ['t-1'],
      signal: pageAbort.signal,
      catchUp: async () => true,
      onError: () => {}
    })
    expect(loadedPages).toBe(1)
  } finally {
    dateNow.mockRestore()
  }
})
