import { setImmediate } from 'node:timers/promises'
import type { DeletedChatsDiscardStage } from '../../../shared/telemetry/schemas/telemetry-deleted-chats-event-schemas'
import { systemPowerGeneration } from '../../power/system-power-lifecycle'
import { isHostStoppingOrShuttingDown } from '../../startup/quit/host-shutdown-state'
import { DeletedChatsDiscardPass } from '../../telemetry/deleted-chats-telemetry'
import type { JournalSqlMaintenance } from './journal-sql-maintenance'
import type { JournalMaintenanceIdleGate } from './journal-sql-maintenance-idle-gate'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'

export type ForgottenChatsPassOutcome = 'done' | 'slept' | 'stopped'

/** Rows of chats the record store deleted, page by page like retired epochs. */
export async function runForgottenChatsPass(args: {
  readers: Pick<JournalSqlReaderPool, 'database'>
  stopped: AbortSignal
  pages: (
    operation: Extract<JournalSqlMaintenance, { kind: 'chat-discard' }>,
    limit: number,
    onPage: (page: { more: unknown }) => void
  ) => Promise<boolean>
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

/** Runs retired-page and forgotten-chat passes and updates the idle gate's backoff or sleep state. */
export async function runJournalMaintenanceSweep(args: {
  retiredPages: () => Promise<void>
  readers: Pick<JournalSqlReaderPool, 'database'>
  stopped: AbortSignal
  pages: (
    operation: Extract<JournalSqlMaintenance, { kind: 'chat-discard' }>,
    limit: number,
    onPage: (page: { more: unknown }) => void
  ) => Promise<boolean>
  idleGate: JournalMaintenanceIdleGate
  reportError: (error: unknown) => void
  startedAt?: number
}): Promise<void> {
  const { retiredPages, readers, stopped, pages, idleGate, reportError } = args
  const sweepStartedAt = args.startedAt ?? Date.now()
  let failed = false
  let slept = false
  const retiredPower = systemPowerGeneration()
  await retiredPages().catch((error) => {
    if (stopped.aborted || isHostStoppingOrShuttingDown()) {
      return
    }
    if (systemPowerGeneration() !== retiredPower) {
      slept = true
      return
    }
    failed = true
    reportError(error)
  })
  const forgottenOutcome = await runForgottenChatsPass({ readers, stopped, pages }).catch(
    (error) => {
      failed = true
      reportError(error)
      return 'failed' as const
    }
  )
  if (forgottenOutcome === 'slept') {
    slept = true
  }
  if (!stopped.aborted && !isHostStoppingOrShuttingDown()) {
    if (failed) {
      idleGate.recordSweep(true, sweepStartedAt)
    } else if (slept) {
      idleGate.recordSleptSweep()
    } else {
      idleGate.recordSweep(false)
    }
  }
}
