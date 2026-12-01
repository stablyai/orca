import { expect, it, vi } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import { CodexThreadSpawnSourceCache } from '../../app-server/shared-servers/codex-thread-spawn-source-cache'
import { rebuildKeptCodexHelpers } from './codex-kept-helper-rebuild'
import { catchUpCodexThread } from './codex-structured-thread-catch-up'
import { chat, codexWith, SESSION } from './codex-thread-catch-up-contract-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'

// PR #52900: chats reopening at once on one shared server look for loaded helpers only metadata
// names. Each loaded thread's source is read once for all of them, not once per chat (C×U reads
// against the server's four read permits).

async function reopenAtOnce(chats: number, loaded: number): Promise<number> {
  const ids = Array.from({ length: loaded }, (_, at) => `loaded-${String(at).padStart(3, '0')}`)
  const sources = new CodexThreadSpawnSourceCache()
  let lists = 0
  let reads = 0
  // Every chat has listed the loaded threads before any read answers.
  let opened!: () => void
  const barrier = new Promise<void>((resolve) => (opened = resolve))
  const connection = {
    request: async (method: string) => {
      if (method === 'thread/loaded/list') {
        if (++lists === chats) {
          void setImmediate().then(opened)
        }
        return { data: ids, nextCursor: null }
      }
      reads += 1
      await barrier
      return { thread: { source: { subAgent: { thread_spawn: { parent_thread_id: 'other' } } } } }
    },
    relay: {
      reattached: false,
      ownServer: false,
      releaseOutput: () => {},
      endedWork: () => undefined,
      openWork: () => undefined,
      claimHelper: () => true,
      heldByOther: () => false,
      spawnSources: sources
    }
  }
  await Promise.all(
    Array.from({ length: chats }, (_, at) =>
      rebuildKeptCodexHelpers({
        connection,
        sessionId: `chat-${at}`,
        primaryThreadId: `root-${at}`,
        spawned: new Map(),
        followed: [],
        working: new Map(),
        hadHelpers: true,
        catchUp: async () => true,
        onError: () => {}
      })
    )
  )
  return reads
}

it('reads each loaded thread once however many chats reopen at once', async () => {
  for (const loaded of [8, 80]) {
    expect(await reopenAtOnce(1, loaded)).toBe(loaded)
    expect(await reopenAtOnce(4, loaded)).toBe(loaded)
  }
})

// PR #52900: a helper's reopen restores only the turns its history discovery picked, not every
// settled turn on the same page (each restore reads and re-projects its saved rows).
it("restores only a helper's changed turn, however long its history", async () => {
  for (const turns of [10, 100]) {
    const c = await chat({ now: 1_700_000_000_000 })
    // Each restore reads the turn's saved rows once, through the journal's history reads.
    const restores = vi.spyOn(c.journal.reads, 'historyItems')
    const history = (last: string) =>
      Array.from({ length: turns }, (_, at) => ({
        id: `h-${at}`,
        status: 'completed',
        itemsView: 'full',
        startedAt: 1_700_000_000 + at,
        completedAt: 1_700_000_000 + at,
        items: [
          { type: 'agentMessage', id: `m-${at}`, text: at === turns - 1 ? last : `answer ${at}` }
        ]
      }))
    const rebuild = async (last: string) => {
      await catchUpCodexThread({
        connection: codexWith(history(last)),
        threadId: 'helper',
        sessionId: SESSION,
        sink: c.deferred.sink,
        liveTurns: true,
        helper: {
          turnScope: () => AGENT_JOURNAL_THREAD_SCOPE,
          linkage: () => ({ agentId: 'helper', producerKind: 'agent' })
        }
      })
      await c.deferred.drained()
    }
    await rebuild('first')
    restores.mockClear()
    // Its latest turn changed while no app was attached; every earlier one is saved and settled.
    await rebuild('first, then more')
    expect(restores).toHaveBeenCalledTimes(1)
  }
})

it('bounds helper summary page scans at inherited or settled history instead of walking every page', async () => {
  const makeTurns = (prefix: string, count: number, startSec: number) =>
    Array.from({ length: count }, (_, at) => ({
      id: `${prefix}-${at}`,
      status: 'completed',
      itemsView: 'full',
      startedAt: startSec + at,
      completedAt: startSec + at,
      items: [{ type: 'agentMessage', id: `m-${prefix}-${at}`, text: `answer ${prefix}-${at}` }]
    }))

  for (const parentTurnCount of [200, 1_000]) {
    const c = await chat({ now: 1_700_000_000_000 })
    const parentTurns = makeTurns('p', parentTurnCount, 1_700_000_000)
    const helperTurns = makeTurns('h', 5, 1_700_010_000)
    const base = codexWith([...parentTurns, ...helperTurns])
    let summaryPages = 0
    const connection = {
      request: async (method: string, params?: Record<string, unknown>) => {
        if (method === 'thread/turns/list' && params?.itemsView === 'summary') {
          summaryPages++
        }
        return base.request(method, params)
      }
    }
    await catchUpCodexThread({
      connection,
      threadId: 'helper-inherited',
      sessionId: SESSION,
      sink: c.deferred.sink,
      liveTurns: true,
      helper: {
        turnScope: () => AGENT_JOURNAL_THREAD_SCOPE,
        linkage: () => ({ agentId: 'helper-inherited', producerKind: 'agent' }),
        inherited: new Set(parentTurns.map((t) => t.id))
      }
    })
    await c.deferred.drained()
    // codexWith serves 2 turns/page: 5 helper turns + 1 inherited boundary = 3 pages regardless of parent depth.
    expect(summaryPages).toBe(3)
  }

  for (const ownTurnCount of [20, 100]) {
    const c = await chat({ now: 1_700_000_000_000 })
    const ownTurns = makeTurns('s', ownTurnCount, 1_700_000_000)
    await catchUpCodexThread({
      connection: codexWith(ownTurns),
      threadId: 'helper-settled',
      sessionId: SESSION,
      sink: c.deferred.sink,
      liveTurns: true,
      helper: {
        turnScope: () => AGENT_JOURNAL_THREAD_SCOPE,
        linkage: () => ({ agentId: 'helper-settled', producerKind: 'agent' })
      }
    })
    await c.deferred.drained()

    const updated = [
      ...ownTurns,
      {
        id: 's-new',
        status: 'completed',
        itemsView: 'full',
        startedAt: 1_700_020_000,
        completedAt: 1_700_020_000,
        items: [{ type: 'agentMessage', id: 'm-s-new', text: 'latest' }]
      }
    ]
    const base = codexWith(updated)
    let summaryPages = 0
    let reportedTurns: readonly string[] = []
    const connection = {
      request: async (method: string, params?: Record<string, unknown>) => {
        if (method === 'thread/turns/list' && params?.itemsView === 'summary') {
          summaryPages++
        }
        return base.request(method, params)
      }
    }
    await catchUpCodexThread({
      connection,
      threadId: 'helper-settled',
      sessionId: SESSION,
      sink: c.deferred.sink,
      liveTurns: true,
      onTurnIds: (ids) => {
        reportedTurns = ids
      },
      helper: {
        turnScope: () => AGENT_JOURNAL_THREAD_SCOPE,
        linkage: () => ({ agentId: 'helper-settled', producerKind: 'agent' })
      }
    })
    await c.deferred.drained()
    expect(summaryPages).toBeLessThanOrEqual(2)
    // Early stop still reports every previously known turn so nested helpers inherit full parent coverage.
    expect(reportedTurns).toContain('s-0')
    expect(reportedTurns).toContain('s-new')
  }
})
