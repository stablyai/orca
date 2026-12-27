import { expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { rebuildKeptCodexHelpers } from './codex-kept-helper-rebuild'
import type { KeptCodexHelperLeads } from './codex-kept-reopen'
import { catchUpCodexThread } from './codex-structured-thread-catch-up'
import {
  chat,
  codexWith,
  SESSION,
  THREAD,
  turn
} from './codex-thread-catch-up-contract-test-fixture'

it('retries Codex history catch-up when a concurrent journal write advances the cursor during RPC reads', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const history = codexWith([turn(1), turn(2)])
  let injectedConcurrentWrite = false

  const committed = await catchUpCodexThread({
    connection: {
      request: async (method, params) => {
        const page = await history.request(method, params)
        if (!injectedConcurrentWrite) {
          injectedConcurrentWrite = true
          await c.journal.appendItem(
            { provider: 'orca', clientMessageId: 'concurrent-user-note' },
            { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'h' }] },
            { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          )
        }
        return page
      }
    },
    threadId: THREAD,
    sessionId: SESSION,
    sink: c.deferred.sink
  })
  await c.deferred.drained()

  expect(committed).toBe(true)
  const texts = await c.texts()
  expect(texts).toContain('user:h')
  expect(texts).toContain('assistant:answer 1')
  expect(texts).toContain('assistant:answer 2')
})

it('gives up cleanly after bounded stale-history retries under continuous concurrent writes', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const history = codexWith([turn(1)])
  let attempts = 0
  const warnings: { message: string; meta?: Record<string, unknown> }[] = []

  const committed = await catchUpCodexThread({
    connection: {
      request: async (method, params) => {
        const page = await history.request(method, params)
        if (method === 'thread/turns/list' && params?.itemsView === 'summary') {
          attempts += 1
          await c.journal.appendItem(
            { provider: 'orca', clientMessageId: `concurrent-write-${attempts}` },
            {
              kind: 'message',
              role: 'user',
              blocks: [{ type: 'text', text: `write ${attempts}` }]
            },
            { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
          )
        }
        return page
      }
    },
    threadId: THREAD,
    sessionId: SESSION,
    sink: c.deferred.sink,
    logger: {
      warn: (message, meta) => {
        warnings.push({ message, meta })
      },
      error: () => {}
    }
  })
  await c.deferred.drained()

  expect(committed).toBe(false)
  expect(attempts).toBe(3)
  expect(warnings.filter((entry) => entry.meta?.reason === 'stale-history')).toHaveLength(1)
})

it('still delivers helper leads on rebuilt open when writes land during every recovery read', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  await c.journal.appendItem(
    { provider: 'orca', clientMessageId: 'saved-helper-card' },
    {
      kind: 'message',
      role: 'assistant',
      blocks: [
        { type: 'subagent', id: 'child', groupId: 'group', label: 'child', state: 'working' }
      ]
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const realRead = c.journal.reads.codexHistory
  let writes = 0
  c.journal.reads.codexHistory = async (query, signal) => {
    const view = await realRead(query, signal)
    const n = ++writes
    await c.journal.appendItem(
      { provider: 'orca', clientMessageId: `concurrent-note-${n}` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `note ${n}` }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    return view
  }
  const leads: KeptCodexHelperLeads = { spawned: new Map(), working: new Map() }
  const committed = await catchUpCodexThread({
    connection: codexWith([turn(1)]),
    threadId: THREAD,
    liveTurns: true,
    onSpawn: (child, turnId, item) => leads.spawned.set(child, { threadId: THREAD, turnId, item }),
    onHelperCards: (cards) => Object.assign(leads, cards),
    onTurnIds: (turnIds, turnStarts) => Object.assign(leads, { turnIds, turnStarts }),
    sessionId: SESSION,
    sink: c.deferred.sink
  })
  c.journal.reads.codexHistory = realRead
  await c.deferred.drained()

  expect(committed).toBe(false)
  expect([...leads.working.keys()]).toEqual(['child'])
  expect(leads.turnIds).toEqual(['turn-1'])

  const rebuilt = await rebuildKeptCodexHelpers({
    connection: codexWith([]),
    sessionId: SESSION,
    primaryThreadId: THREAD,
    spawned: leads.spawned,
    followed: [],
    working: leads.working,
    queued: leads.queued,
    hadHelpers: leads.hadHelpers === true,
    primaryTurnIds: leads.turnIds,
    primaryTurnStarts: leads.turnStarts,
    catchUp: async () => true,
    onError: () => {}
  })
  expect(rebuilt.helpers).toEqual(['child'])
})
