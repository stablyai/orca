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

it('keeps rebuilt helper leads accurate across a concurrent cut and concurrent writes', async () => {
  const clock = { now: 1_700_000_000_000 }
  const c = await chat(clock)
  const addCard = (id: string) =>
    c.journal.appendItem(
      { provider: 'orca', clientMessageId: `saved-${id}` },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'subagent', id, groupId: 'group', label: id, state: 'working' }]
      },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  const runRebuilt = async (
    turns: Record<string, unknown>[],
    onRead: (readNumber: number) => Promise<unknown> | void
  ) => {
    const realRead = c.journal.reads.codexHistory
    const realInOrder = c.journal.readInOrder.bind(c.journal)
    const history = codexWith(turns)
    const pending: Promise<unknown>[] = []
    let reads = 0
    let inOrder = 0
    c.journal.readInOrder = (read) => {
      inOrder += 1
      return realInOrder(read).finally(() => {
        inOrder -= 1
      })
    }
    c.journal.reads.codexHistory = async (query, signal) => {
      const view = await realRead(query, signal)
      const op = Promise.resolve(onRead(++reads))
      pending.push(op)
      if (inOrder === 0) {
        await op
      }
      return view
    }
    const leads: KeptCodexHelperLeads = { spawned: new Map(), working: new Map() }
    try {
      const committed = await catchUpCodexThread({
        connection: {
          request: async (method, params) => {
            await Promise.all(pending)
            return history.request(method, params)
          }
        },
        threadId: THREAD,
        liveTurns: true,
        onSpawn: (child, turnId, item) =>
          leads.spawned.set(child, { threadId: THREAD, turnId, item }),
        onHelperCards: (cards) => Object.assign(leads, cards),
        onTurnIds: (turnIds, turnStarts) => Object.assign(leads, { turnIds, turnStarts }),
        sessionId: SESSION,
        sink: c.deferred.sink
      })
      await Promise.all(pending)
      await c.deferred.drained()
      return { committed, leads }
    } finally {
      c.journal.reads.codexHistory = realRead
      c.journal.readInOrder = realInOrder
    }
  }

  await addCard('cut-child')
  const cut = await runRebuilt([turn(1)], (n) =>
    n === 1 ? c.replaceEpoch('legacy_import', []) : undefined
  )
  expect(cut.committed).toBe(true)
  expect([...cut.leads.working.keys()]).toEqual([])

  await addCard('kept-child')
  const writes = await runRebuilt([turn(1), turn(2)], (n) =>
    c.journal.appendItem(
      { provider: 'orca', clientMessageId: `concurrent-note-${n}` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: `note ${n}` }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  )
  expect(writes.committed).toBe(false)
  expect([...writes.leads.working.keys()]).toEqual(['kept-child'])
  expect(writes.leads.turnIds).toEqual(['turn-1', 'turn-2'])
  const rebuilt = await rebuildKeptCodexHelpers({
    connection: codexWith([]),
    sessionId: SESSION,
    primaryThreadId: THREAD,
    spawned: writes.leads.spawned,
    followed: [],
    working: writes.leads.working,
    queued: writes.leads.queued,
    hadHelpers: writes.leads.hadHelpers === true,
    primaryTurnIds: writes.leads.turnIds,
    primaryTurnStarts: writes.leads.turnStarts,
    catchUp: async () => true,
    onError: () => {}
  })
  expect(rebuilt.helpers).toEqual(['kept-child'])
})
