import { rmSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { claudeTurnLifecycleIdentity } from '../../claude/structured/turns/claude-turn-lifecycle-item'
import { CLAUDE_SESSION, openRunJournal } from './bot-run-background-work.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { watchBotTurnEnds } from './bot-run-turn-watch'

// #101328: Later turns made each read of the unproven turn return the growing chat history.
it.each([
  [10, 30],
  [100, 300]
])('bounds rows read from an unproven turn across %i later turns', async (laterTurns, maxRows) => {
  vi.useFakeTimers({ now: 0, toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const sessionId = 'chat-x'
  const journal = openRunJournal(sessionId, 'claude', Date.now)
  type Host = Parameters<typeof watchBotTurnEnds>[0]
  let emit: Parameters<Host['subscribe']>[0]['emit'] = () => {}
  let rows = 0
  const watch = watchBotTurnEnds({
    subscribeTurnCompletions: () => () => {},
    subscribe: async (subscription) => {
      emit = subscription.emit
      return () => {}
    },
    currentWork: async () => null,
    journalReads: async () => ({
      ...journal.reads,
      operationWindow: async (...args) => {
        const result = await journal.reads.operationWindow(...args)
        rows += result.snapshot.items.length
        return result
      }
    })
  })
  try {
    const send = journal.admitPrompt('run', 'Check', 'run-prompt')
    journal.writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'run'), {
      kind: 'turn',
      turnId: 'run',
      userItemId: agentJournalSubmissionKey(send.clientMessageId),
      state: 'unverifiable'
    })
    const result = watch.next(send, Date.now() + 6 * 60 * 60 * 1000).catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    rows = 0
    for (let i = 0; i < laterTurns; i++) {
      const id = `later-${i}`
      const later = journal.admitPrompt(id, 'Another question', `prompt-${id}`)
      journal.writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, id), {
        kind: 'turn',
        turnId: id,
        userItemId: agentJournalSubmissionKey(later.clientMessageId),
        state: 'completed',
        outcome: 'success'
      })
      emit({
        type: 'batch',
        sessionId,
        batch: { cursor: journal.cursor(), items: [], removedItemIds: [], submissions: [] },
        queuedMessages: []
      })
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(rows).toBe(maxRows)
    watch.dispose()
    await result
  } finally {
    watch.dispose()
    journal.db.close()
    rmSync(journal.dir, { recursive: true, force: true })
    vi.useRealTimers()
  }
})

// #98893 and #101328: A run waiting for its usage limit to reset keeps its watch for days, beside every other chat.
it('keeps nothing for chats that finish elsewhere while a watch stays open', () => {
  vi.useFakeTimers({ now: 0 })
  let emit: Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0]['emit'] = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unsent watch only subscribes to completions
  const watch = watchBotTurnEnds({
    subscribeTurnCompletions: (s: { emit: typeof emit }) => ((emit = s.emit), () => {})
  } as unknown as StructuredAgentSessionHost)
  const stored = vi.spyOn(Map.prototype, 'set')
  try {
    for (let i = 0; i < 1_000; i++) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only the session id
      emit({ type: 'completion', completion: { sessionId: `other-${i}` } } as Parameters<
        typeof emit
      >[0])
    }
    expect(stored.mock.calls.filter(([k]) => String(k).startsWith('other-'))).toHaveLength(0)
  } finally {
    stored.mockRestore()
    watch.dispose()
    vi.useRealTimers()
  }
})

// #101602: Journal changes during a read must still wait for the bundled wake.
it('keeps reads bundled while a running chat changes every 40 ms', async () => {
  vi.useFakeTimers({ now: 0, toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'] })
  const sessionId = 'chat-x'
  const journal = openRunJournal(sessionId, 'claude', Date.now)
  type Host = Parameters<typeof watchBotTurnEnds>[0]
  let emit: Parameters<Host['subscribe']>[0]['emit'] = () => {}
  let reads = 0
  const watch = watchBotTurnEnds({
    subscribeTurnCompletions: () => () => {},
    subscribe: async (subscription) => {
      emit = subscription.emit
      return () => {}
    },
    currentWork: async () => null,
    journalReads: async () => ({
      ...journal.reads,
      operationWindow: async (...args) => {
        reads += 1
        const result = await journal.reads.operationWindow(...args)
        // ast-grep-ignore: test-no-real-time-wait -- simulates journal read latency on the fake clock.
        await new Promise((resolve) => setTimeout(resolve, 50))
        return result
      }
    })
  })
  try {
    const send = journal.admitPrompt('run', 'Check', 'run-prompt')
    journal.writeItem(claudeTurnLifecycleIdentity(CLAUDE_SESSION, 'run'), {
      kind: 'turn',
      turnId: 'run',
      userItemId: agentJournalSubmissionKey(send.clientMessageId),
      state: 'running'
    })
    const result = watch.next(send).catch(() => {})
    try {
      await vi.advanceTimersByTimeAsync(1_000)
      reads = 0
      for (let i = 0; i < 250; i++) {
        emit({
          type: 'batch',
          sessionId,
          batch: { cursor: journal.cursor(), items: [], removedItemIds: [], submissions: [] },
          queuedMessages: []
        })
        await vi.advanceTimersByTimeAsync(40)
      }
      expect(reads).toBeGreaterThanOrEqual(4)
      expect(reads).toBeLessThanOrEqual(6)
    } finally {
      watch.dispose()
      await vi.advanceTimersByTimeAsync(50)
      await result
    }
  } finally {
    journal.db.close()
    rmSync(journal.dir, { recursive: true, force: true })
    vi.useRealTimers()
  }
})
