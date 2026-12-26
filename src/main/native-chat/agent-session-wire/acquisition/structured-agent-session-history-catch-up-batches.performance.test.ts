import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers'
import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { journalLifecycleItemMutation } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import { readTestJournalItems } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../host/testing/structured-agent-session-logger.test-fixture'
import { runHistoryCatchUp } from './structured-agent-session-history-catch-up'
import { createHistoryCatchUpBatches } from './structured-agent-session-history-catch-up-batches'

const SESSION = 'session-catch-up-batches'
const journals = createTrackedJournalOpener({ legacyInputs: true })
const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup()
  }
})

async function importRows(count: number) {
  const root = await mkdtemp(join(tmpdir(), 'orca-catch-up-batches-'))
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('claude-session', null)
    } satisfies AgentSessionJournalIdentity,
    stateDirectory: root,
    now: () => 1_700_000_000
  })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  deferred.bind({ journal, fence: 1, publish: () => {} })
  cleanups.push(async () => {
    deferred.close()
    await journals.closeAll()
    await rm(root, { recursive: true, force: true })
  })
  let reads = 0
  let turnReads = 0
  let maxTurnReads = 0
  const batchSizes: number[] = []
  const text = 'x'.repeat(2048)
  const reply = (index: number) => ({
    type: 'text' as const,
    get text() {
      // A microtask alone cannot run this marker. Staging has to yield to the event loop.
      if (turnReads === 0) {
        setImmediate(() => {
          turnReads = 0
        })
      }
      reads++
      maxTurnReads = Math.max(maxTurnReads, ++turnReads)
      return `${index}${text}`
    }
  })
  const outcome = await runHistoryCatchUp({
    agentName: 'Claude',
    scope: 'catch-up-batches-performance',
    sessionId: SESSION,
    sink: deferred.sink,
    timeoutMs: 120_000,
    readView: async (history) => ({ physicalCursor: await history.reads.physicalCursor() }),
    prepare: async () => {
      const batches = createHistoryCatchUpBatches(() => {})
      for (let index = 0; index < count; index++) {
        batches.push(
          journalLifecycleItemMutation(
            { turnScope: AGENT_JOURNAL_THREAD_SCOPE },
            { provider: 'legacy', agent: 'claude', sessionId: SESSION, recordId: `row-${index}` },
            {
              kind: 'message',
              role: 'assistant',
              blocks: [reply(index)]
            }
          )
        )
        await batches.pause()
      }
      const plans = await batches.finish('batches-performance', [SESSION, count])
      batchSizes.push(...plans.map((plan) => plan.serializedMutations.length))
      return plans
    }
  })
  expect(outcome).toBe('committed')
  expect((await readTestJournalItems(journal)).length).toBe(count)
  // A 1 MiB slice of 2 KiB replies, plus a possible retry at a full batch boundary.
  expect(maxTurnReads).toBeLessThanOrEqual(513)
  return { reads, batchSizes }
}

// #47819 splits large imports. Only the first row past each 1,024-row batch is serialized twice.
describe('history catch-up batches', () => {
  it(
    'stages each reply once except at batch boundaries and yields between bounded slices',
    async () => {
      expect(await importRows(1_000)).toEqual({ reads: 1_000, batchSizes: [1_000] })
      expect(await importRows(10_000)).toEqual({
        reads: 10_009,
        batchSizes: [...Array<number>(9).fill(1_024), 784]
      })
    },
    /* 11k real SQLite row writes run well past the default timeout on a slow CI runner. */ 180_000
  )
})
