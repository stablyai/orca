// A watch-pr wait re-made from the run its last wait woke: Orca Cloud tells the new wait the pull
// request's current state again under the same key, which must not wake it a second time.
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import { takingAutomation } from './automation-trigger-runs'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const PR = 'stablyai/orca#482'
const HEAD = 'a'.repeat(40)

describe('a re-made pull request wait', () => {
  let store: Awaited<ReturnType<typeof createStore>>

  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-wait-heard-test-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T08:00:00Z'))
    store = await createStore()
    store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  /** A wait as `automations watch-pr` makes it. */
  function watch(botId = 'b1') {
    return store.createAutomation({
      name: `PR ${PR}`,
      prompt: 'Read the PR fresh.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      bot: { botId, runsIn: 'chat', chat: { sessionId: 'chat-1' }, resultsTo: 'chat' },
      on: (['ci_finished', 'pr_conflicted', 'review'] as const).map((event) => ({
        id: event,
        source: 'github' as const,
        event,
        subject: PR
      })),
      once: { by: Date.now() + 60 * 60 * 1000 }
    })
  }

  function event(kind: 'ci_finished' | 'review', key: string): AutomationRunEvent {
    return {
      // The rules keep the ids they were made with, so each wait's rule on `kind` has this one.
      triggerId: kind,
      source: 'github',
      event: kind,
      key,
      subject: PR,
      // After any wait here is made, so only what it heard can refuse it.
      occurredAt: Date.now() + 60_000,
      text: 'All 12 checks passed on aaaaaaa. [result=passed]'
    }
  }

  it("starts nothing on the state its bot's last wait woke on, and runs on anything new", () => {
    const passed = event('ci_finished', `ci-finished:1:${HEAD}:1`)
    const last = watch()
    // The last wait woke on CI passing, and its run (still going) makes the next wait.
    store.createAutomationRun(last, passed.occurredAt, 'event', passed)
    const next = watch()

    expect(takingAutomation(store, next.id, passed)).toBeNull()
    // A new result on that head, a new head, or a review still wakes it.
    const failed = event('ci_finished', `ci-finished:1:${HEAD}:2`)
    expect(takingAutomation(store, next.id, failed)?.id).toBe(next.id)
    const pushed = event('ci_finished', `ci-finished:1:${'b'.repeat(40)}:1`)
    expect(takingAutomation(store, next.id, pushed)?.id).toBe(next.id)
    expect(takingAutomation(store, next.id, event('review', 'review-1'))?.id).toBe(next.id)
  })

  it('still runs on state a refused run never woke the bot on', () => {
    const passed = event('ci_finished', `ci-finished:1:${HEAD}:1`)
    const last = watch()
    const refused = store.createAutomationRun(last, passed.occurredAt, 'event', passed)
    store.updateAutomationRun({ runId: refused.id, status: 'skipped_unavailable' })
    const next = watch()

    expect(takingAutomation(store, next.id, passed)?.id).toBe(next.id)
  })

  it("still runs on state only another bot's wait heard", () => {
    const passed = event('ci_finished', `ci-finished:1:${HEAD}:1`)
    const other = watch('b2')
    store.createAutomationRun(other, passed.occurredAt, 'event', passed)
    const next = watch()

    expect(takingAutomation(store, next.id, passed)?.id).toBe(next.id)
  })
})
