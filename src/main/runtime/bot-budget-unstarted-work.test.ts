import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { recordBotBudgetUnstartedWork } from './bot-budget-unstarted-work'
import type { OrcaRuntimeService } from './orca-runtime'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from './agent-session/records/agent-session-record-store-test-harness'
import { withTestAgentSessionDatabase } from './agent-session/records/agent-session-record-store-persistence.test-fixture'

it('frees a bot whose cleanup could not be saved, once the ledger takes writes again', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'budget-unstarted-'))
  try {
    const store = await openTestAgentSessionRecordStore(directory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder uses only the real record store.
    const runtime = {
      openAgentSessionRecordStore: async () => store
    } as unknown as OrcaRuntimeService
    const sourceId = 'peer-mail:mail'
    await recordBotBudgetUnstartedWork(runtime, ['first'], sourceId, {
      now: 1000,
      incarnation: 'delivered'
    })
    await withTestAgentSessionDatabase(directory, (sql) =>
      sql.exec(`CREATE TRIGGER refuse_second BEFORE INSERT ON bot_budget_unavailable
          WHEN NEW.bot_id='second' BEGIN SELECT RAISE(ABORT,'write fault'); END;
        CREATE TRIGGER refuse_end BEFORE INSERT ON bot_budget_source_ends
          BEGIN SELECT RAISE(ABORT,'write fault'); END`)
    )
    await expect(
      recordBotBudgetUnstartedWork(runtime, ['first', 'second'], sourceId, {
        now: 2000,
        incarnation: 'unsent'
      })
    ).rejects.toThrow('write fault')
    const attempts = () =>
      withTestAgentSessionDatabase(directory, (sql) =>
        sql
          .prepare(
            `SELECT incarnation,started_at,completed_at FROM bot_budget_unavailable WHERE bot_id='first'
            UNION SELECT incarnation,started_at,completed_at FROM bot_budget_unavailable_history WHERE bot_id='first'
            ORDER BY started_at`
          )
          .all()
      )
    const delivered = { incarnation: 'delivered', started_at: 1000, completed_at: null }
    expect(await attempts()).toEqual([
      delivered,
      { incarnation: 'unsent', started_at: 2000, completed_at: null }
    ])
    await withTestAgentSessionDatabase(directory, (sql) => sql.exec('DROP TRIGGER refuse_end'))
    await vi.waitFor(
      async () =>
        expect(await attempts()).toEqual([
          delivered,
          { incarnation: 'unsent', started_at: 2000, completed_at: 2000 }
        ]),
      { timeout: 10_000 }
    )
  } finally {
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})

it('frees a bot whose first write was saved but reported as failed', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'budget-unacknowledged-'))
  try {
    const store = await openTestAgentSessionRecordStore(directory)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the recorder uses only the real record store.
    const runtime = {
      openAgentSessionRecordStore: async () => store
    } as unknown as OrcaRuntimeService
    const save = store.botBudgets.markUnavailable.bind(store.botBudgets)
    vi.spyOn(store.botBudgets, 'markUnavailable').mockImplementationOnce(async (input) => {
      await save(input)
      throw new Error('no acknowledgement')
    })
    await expect(
      recordBotBudgetUnstartedWork(runtime, ['bot'], 'peer-mail:mail', {
        now: 1000,
        incarnation: 'unsent'
      })
    ).rejects.toThrow('no acknowledgement')
    expect(await store.botBudgets.activeSources('bot')).toEqual([])
  } finally {
    await closeTestAgentSessionDatabase(directory)
    await rm(directory, { recursive: true, force: true })
  }
})
