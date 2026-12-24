import { setImmediate } from 'node:timers/promises'
import type { DeletedChatsDiscardStage } from '../../../shared/telemetry/schemas/telemetry-deleted-chats-event-schemas'
import { systemPowerGeneration } from '../../power/system-power-lifecycle'
import { isHostStoppingOrShuttingDown } from '../../startup/quit/host-shutdown-state'
import { DeletedChatsDiscardPass } from '../../telemetry/deleted-chats-telemetry'
import type { JournalSqlMaintenance } from './journal-sql-maintenance'
import type { JournalMaintenanceIdleGate } from './journal-sql-maintenance-idle-gate'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'

export type ForgottenChatsPassOutcome = 'done' | 'slept' | 'stopped'

type DiscardPages = (
  operation: Extract<JournalSqlMaintenance, { kind: 'chat-discard' }>,
  limit: number,
  onPage: (page: { more: unknown }) => void
) => Promise<boolean>

/** Rows of chats the record store deleted, page by page like retired epochs. */
export async function runForgottenChatsPass(args: {
  readers: Pick<JournalSqlReaderPool, 'database'>
  stopped: AbortSignal
  pages: DiscardPages
}): Promise<ForgottenChatsPassOutcome> {
  const { readers, stopped, pages } = args
  const pass = new DeletedChatsDiscardPass()
  const powerGeneration = systemPowerGeneration()
  let stage: DeletedChatsDiscardStage = 'find'
  try {
    for (let after: string | null = null; !stopped.aborted;) {
      await setImmediate()
      if (stopped.aborted) {
        return 'stopped'
      }
      stage = 'find'
      const page = await readers.database({ kind: 'forgotten-chats', after }, { signal: stopped })
      if (stopped.aborted) {
        return 'stopped'
      }
      if (page.kind !== 'forgotten-chats') {
        throw new Error('journal reader returned no forgotten chats')
      }
      for (const sessionId of page.sessionIds) {
        stage = 'delete'
        // Each page counts as it lands, so a later page's failure still reports what was freed.
        await pages({ kind: 'chat-discard', sessionId }, Infinity, (done) => pass.note(done))
        if (stopped.aborted) {
          return 'stopped'
        }
      }
      after = page.sessionIds.at(-1) ?? null
      if (after === null) {
        return 'done'
      }
    }
    return 'stopped'
  } catch (error) {
    if (stopped.aborted || isHostStoppingOrShuttingDown()) {
      return 'stopped'
    }
    if (systemPowerGeneration() !== powerGeneration) {
      return 'slept'
    }
    pass.fail(stage, error)
    throw error
  } finally {
    pass.report()
  }
}

/** Runs retired-page and forgotten-chat passes; only forgotten-chat retries back off across ticks. */
export async function runJournalMaintenanceSweep(args: {
  retiredPages: () => Promise<void>
  readers: Pick<JournalSqlReaderPool, 'database'>
  stopped: AbortSignal
  pages: DiscardPages
  idleGate: JournalMaintenanceIdleGate
  reportError: (error: unknown) => void
  periodicTick: boolean
}): Promise<void> {
  const { retiredPages, readers, stopped, pages, idleGate, reportError, periodicTick } = args
  if (idleGate.needsRetiredSweep) {
    let retiredFailed = false
    const retiredPower = systemPowerGeneration()
    await retiredPages().catch((error) => {
      if (stopped.aborted || isHostStoppingOrShuttingDown()) {
        return
      }
      retiredFailed = true
      if (systemPowerGeneration() === retiredPower) {
        reportError(error)
      }
    })
    if (!stopped.aborted && !isHostStoppingOrShuttingDown()) {
      idleGate.recordRetiredSweep(retiredFailed)
    }
  }
  if (
    !stopped.aborted &&
    !isHostStoppingOrShuttingDown() &&
    idleGate.takeForgottenSweep(periodicTick)
  ) {
    const outcome = await runForgottenChatsPass({ readers, stopped, pages }).catch((error) => {
      reportError(error)
      return 'failed' as const
    })
    if (!stopped.aborted && !isHostStoppingOrShuttingDown() && outcome !== 'stopped') {
      idleGate.recordForgottenSweep(outcome)
    }
  }
}
