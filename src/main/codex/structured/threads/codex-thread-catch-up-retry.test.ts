import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { record } from '../../../native-chat/agent-session-wire/recovery/testing/structured-agent-session-restart-resume.test-fixture'
import * as rollouts from '../../history/rollouts/codex-store-rollout'
import { codexProviderHandleLink } from '../acquisition/codex-structured-owner-identity'
import * as provider from '../session-lifecycle/codex-provider-session-rename'
import { createCodexAtRestHistory } from '../session-lifecycle/codex-session-history-refresh'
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

it('discards a torn Codex Desktop read and retries the stable rollout without duplicating turns', async ({
  onTestFinished
}) => {
  const threadId = '019fd532-7c11-7a90-b6de-4e1a2c3d5f60'
  const now = 1_700_000_000_000
  const c = await chat({ now }, threadId)
  await c.open([turn(1)])
  const path = join(c.root, 'rollout.jsonl')
  await writeFile(path, 'initial\n')
  const link = codexProviderHandleLink({
    threadId,
    fence: 1,
    origin: 'adopted',
    resumed: false,
    observedAt: now
  })
  const input = {
    record: agentSessionConversationView({
      ...record({ chain: [link] }),
      sessionId: SESSION,
      accountHome: { variable: 'CODEX_HOME', path: c.root }
    }),
    journal: c.journal,
    logger: recordingStructuredAgentSessionLogger().logger
  }
  const refresh = createCodexAtRestHistory({
    resolveLaunchArgs: () => [],
    resolveWorkspacePath: async () => c.root
  })
  const lookup = vi.spyOn(rollouts, 'findCodexThreadRollout').mockResolvedValue(path)
  const server = vi.spyOn(provider, 'runCodexProviderAppServer')
  onTestFinished(() => {
    lookup.mockRestore()
    server.mockRestore()
  })
  const turns = [turn(1), turn(2)]
  server.mockImplementation(async (_record, _deps, _options, read) => {
    const result = codexWith(turns)
    return read(
      {
        notify: () => {},
        request: async (method, params) => {
          const page = await result.request(method, params)
          if (turns.length === 2) {
            await appendFile(path, 'concurrent write\n')
            turns.push(turn(3))
          }
          return page
        }
      },
      c.root
    )
  })
  const before = c.journal.cursor()
  await refresh.reconcile(input)
  expect(c.journal.cursor()).toEqual(before)
  await refresh.reconcile(input)
  expect((await c.texts()).filter((text) => text.startsWith('assistant:'))).toEqual([
    'assistant:answer 1',
    'assistant:answer 2',
    'assistant:answer 3'
  ])
  turns.push(turn(4))
  await refresh.reconcile(input)
  expect(await c.texts()).not.toContain('assistant:answer 4')
  await appendFile(path, 'next turn\n')
  await refresh.reconcile(input)
  expect(await c.texts()).toContain('assistant:answer 4')
})
