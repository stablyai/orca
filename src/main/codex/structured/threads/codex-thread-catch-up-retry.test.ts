import { expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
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
