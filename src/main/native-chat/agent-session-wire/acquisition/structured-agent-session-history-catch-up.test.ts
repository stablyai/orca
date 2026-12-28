import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { codexHelperSettlement } from '../../../codex/history/journal-views/codex-history-helper-view'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { journalLifecycleItemMutation } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import { readTestJournalItems } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { testEventSinkLogging } from '../host/testing/structured-agent-session-logger.test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import {
  captureHistoryCatchUpView,
  runHistoryCatchUp,
  StaleHistoryError
} from './structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatch } from './structured-agent-session-history-catch-up-batch'

const SESSION = 'session-catch-up-retry'
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

const message = (text: string) => ({
  kind: 'message' as const,
  role: 'assistant' as const,
  blocks: [{ type: 'text' as const, text }]
})

function importedPlan(text: string) {
  const batch = createHistoryCatchUpBatch()
  batch.push(
    journalLifecycleItemMutation(
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
      { provider: 'legacy', agent: 'claude', sessionId: SESSION, recordId: text },
      message(text)
    )
  )
  return batch.finish(`import:${text}`, [text])
}

async function chat() {
  const root = await mkdtemp(join(tmpdir(), 'orca-catch-up-retry-'))
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('claude-session', null)
    } satisfies AgentSessionJournalIdentity,
    stateDirectory: root
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  return {
    sink: deferred.sink,
    writeOutsideImport: (text: string) =>
      journal.appendItem({ provider: 'orca', clientMessageId: text }, message(text), {
        fence: 1,
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }),
    texts: async () => {
      await deferred.drained()
      return (await readTestJournalItems(journal)).flatMap(({ body }) =>
        body.kind === 'message'
          ? body.blocks.map((block) => (block.type === 'text' ? block.text : ''))
          : []
      )
    }
  }
}

const run = { agentName: 'Claude', scope: 'catch-up-retry', sessionId: SESSION }

// A helper queue saves no chat row, yet reading again would plan over it.
const queue = { lineage: ['helper'], children: ['child'] }
const queuePlan = createHistoryCatchUpBatch().finish(
  codexHelperSettlement('helper', 'queue'),
  [queue],
  undefined,
  queue
)

it.each([
  ['a row', importedPlan('first'), ['first', 'outside']],
  ['a helper queue', queuePlan, ['outside']]
])('does not retry a plan that goes stale after %s landed', async (_name, first, texts) => {
  const c = await chat()
  let prepared = 0
  let commits = 0

  const outcome = await runHistoryCatchUp({
    ...run,
    sink: {
      ...c.sink,
      tryAppendTransition: (transition) => {
        if (++commits === 2) {
          void c.writeOutsideImport('outside')
        }
        return c.sink.tryAppendTransition!(transition)
      }
    },
    timeoutMs: 60_000,
    readView: async (history) => ({ physicalCursor: await history.reads.physicalCursor() }),
    prepare: async () => {
      prepared++
      return [first, importedPlan('second')]
    }
  })

  expect(outcome).toBe('skipped')
  expect(prepared).toBe(1)
  expect(await c.texts()).toEqual(texts)
})

it('gives a retry only the time left from the first attempt', async () => {
  const c = await chat()
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  let prepared = 0

  const outcome = await runHistoryCatchUp({
    ...run,
    sink: c.sink,
    timeoutMs: 60_000,
    readView: async (history) => ({ physicalCursor: await history.reads.physicalCursor() }),
    // 40s per attempt: the retry starts inside the 60s deadline and ends past it.
    prepare: async () => {
      now += 40_000
      if (++prepared === 1) {
        throw new StaleHistoryError()
      }
      return importedPlan('late')
    }
  })

  expect(outcome).toBe('skipped')
  expect(prepared).toBe(2)
  expect(await c.texts()).toEqual([])
})

it('marks the view stale when a write lands during the read without losing or doubling rows', async () => {
  const c = await chat()
  let reads = 0
  const seen: { before: boolean; after: boolean }[] = []

  const outcome = await runHistoryCatchUp({
    ...run,
    sink: c.sink,
    timeoutMs: 60_000,
    readView: (history, signal) =>
      captureHistoryCatchUpView(
        history,
        async () => {
          const before = await history.reads.hasItems(signal)
          if (++reads === 1) {
            await c.writeOutsideImport('outside')
          }
          const after = await history.reads.hasItems(signal)
          return { before, after }
        },
        signal
      ),
    prepare: async ({ view }) => {
      const { before, after } = await view()
      seen.push({ before, after })
      return importedPlan('imported')
    }
  })

  expect(outcome).toBe('committed')
  expect(reads).toBe(2)
  expect(seen).toEqual([{ before: true, after: true }])
  expect(await c.texts()).toEqual(['outside', 'imported'])
})
