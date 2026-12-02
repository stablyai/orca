import { afterEach, expect, it, vi } from 'vitest'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { readFailedTurnHold } from '../../../../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import type { JournalLifecycleBatchInput } from '../../../agent-session-journal/journal-store-contracts'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { migrateJournalDomainSchema } from '../../../agent-session-journal/journal-domain-schema'
import { hasJournalLookupIndex } from '../../../agent-session-journal/journal-sql-index-presence'
import { getConnectionExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  hostSleepKey,
  WorktreeTerminalSleepStates
} from '../../../../runtime/terminal/stop/worktree-terminal-sleep-key'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

// #54973: held bot receipts must not repeat journal reconstruction.
it.each([
  { upgraded: false, count: 128 },
  { upgraded: false, count: 1280 },
  { upgraded: true, count: 128 },
  { upgraded: true, count: 1280 }
])(
  'reuses the current cut with $count scoped rows (upgraded=$upgraded)',
  async ({ upgraded, count }) => {
    const sleeps = new WorktreeTerminalSleepStates<true>()
    const current = await createQueuedMessageTestRig({
      now: () => NOW,
      usageLimitAutoContinue: {
        isEnabled: () => true,
        isWorkspaceAsleep: (id) => sleeps.hasWorkspace(id),
        subscribe: () => () => {}
      }
    })
    rig = current
    const { host, store } = current
    await store.setSessionTabVisibility(SESSION, true)
    const { journal } = await host.conversation(SESSION)
    const fence = store.getRecord(SESSION)!.lease.runtimeFence
    const turnItemId = agentJournalItemKey({ provider: 'orca', clientMessageId: 'usage-limited' })
    await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
    for (let offset = 0; offset < count; offset += 64) {
      const mutations: JournalLifecycleBatchInput['mutations'] = Array.from(
        { length: Math.min(64, count - offset) },
        (_, i) => ({
          kind: 'item',
          identity: { provider: 'orca', clientMessageId: `status-${offset + i}` },
          body: { kind: 'status', tone: 'info', text: 'Working' },
          turnScope: { kind: 'turn', turnItemId }
        })
      )
      await journal.appendLifecycleBatch({ settlementId: `batch-${offset}`, fence, mutations })
    }
    await withTestAgentSessionDatabase(current.root, (db) => {
      if (upgraded) {
        // The current migration leaves these fresh-only indexes absent on populated older profiles.
        db.exec(
          'DROP INDEX journal_items_usage_limit_status; DROP INDEX journal_items_root_turn_position'
        )
        migrateJournalDomainSchema(db)
      }
      expect(hasJournalLookupIndex(db, 'journal_items_usage_limit_status')).toBe(!upgraded)
      expect(hasJournalLookupIndex(db, 'journal_items_root_turn_position')).toBe(!upgraded)
    })
    const receipt = () => readFailedTurnHold(host, SESSION, 'published')
    expect(await host.readUsageLimitContinue(SESSION)).toMatchObject({ state: 'scheduled' })
    const fullCut = vi.spyOn(journal.reads, 'usageLimitCut')
    const boundedCut = vi.spyOn(journal.reads, 'usageLimitCutBounded')
    const pauses = vi.spyOn(journal.queuedMessages, 'pauses')
    const hold = vi.spyOn(journal.queuedMessages, 'failureHolds')
    const originalObserver = journal.reads.observer.bind(journal.reads)
    const observer = vi.spyOn(journal.reads, 'observer')
    const scheduled = { usageLimit: { state: 'scheduled', resetsAt: RESET } }

    for (let send = 0; send < 3; send++) {
      expect(await receipt()).toMatchObject(scheduled)
    }
    expect(hold).toHaveBeenCalledTimes(3)
    expect(observer).not.toHaveBeenCalled()

    const changed = NOW + 120_000
    let finish = () => {}
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    observer.mockImplementation(async (input) => {
      await pending
      return originalObserver(input)
    })
    try {
      await appendUsageLimitedTurn(journal, { fence, resetsAt: changed, name: 'new-limit' })
      const started = observer.mock.calls.length
      expect(await receipt()).toEqual({ usageLimit: { state: 'none' } })
      expect(await receipt()).toEqual({ usageLimit: { state: 'none' } })
      expect(observer).toHaveBeenCalledTimes(started)
    } finally {
      finish()
    }
    await eventually(() =>
      expect(host.currentUsageLimitCut(SESSION, journal)).toMatchObject({ resetsAt: changed })
    )
    expect(await receipt()).toMatchObject({ usageLimit: { state: 'scheduled', resetsAt: changed } })
    expect(hold).toHaveBeenCalledTimes(6)
    const sleepKey = hostSleepKey(
      getConnectionExecutionHostId(null),
      store.getRecord(SESSION)!.location.workspaceId
    )
    sleeps.set(sleepKey, true)
    expect(await receipt()).toMatchObject({ usageLimit: { state: 'off', off: 'asleep' } })
    sleeps.delete(sleepKey)
    expect(await receipt()).toMatchObject({ usageLimit: { state: 'scheduled', resetsAt: changed } })
    const cut = host.currentUsageLimitCut(SESSION, journal)!
    await host.usageLimitContinue.cancel({
      sessionId: SESSION,
      turnItemId: cut.turnItemId,
      resetsAt: changed
    })
    expect(await receipt()).toMatchObject({ usageLimit: { state: 'cancelled' } })
    expect(fullCut).not.toHaveBeenCalled()
    expect(boundedCut).not.toHaveBeenCalled()
    expect(pauses).not.toHaveBeenCalled()
    await readFailedTurnHold(host, SESSION)
    expect(fullCut).toHaveBeenCalledTimes(1)
    expect(pauses).not.toHaveBeenCalled()
  },
  90_000
)
