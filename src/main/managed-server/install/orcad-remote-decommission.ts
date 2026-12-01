// Journal instance-bound stop under the activation fence; refuse live/unknown terminal census and deactivate only after proven exit.
import { randomUUID } from 'node:crypto'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import {
  readOrcadActivationRecord,
  writeOrcadActivationRecord
} from '../activation/orcad-activation-record-store'
import { sameOrcadActivationRecord } from '../activation/orcad-activation-transaction'
import { writeOrcadActivationTransaction } from '../activation/orcad-activation-transaction-store'
import { withOrcadActivationLock } from '../activation/orcad-activation-lock'
import { orcadActivationFenceRefusal } from '../activation/orcad-activation-fence-hold'
import { runFencedStop } from '../activation/orcad-fenced-stop'
import {
  committedOrcadDecommissionRecord,
  createOrcadDecommissionTransaction,
  withOrcadDecommissionProcessExited,
  withOrcadDecommissionStopDispatched
} from '../lifecycle/orcad-decommission-transaction'
import { readRemoteOrcadManagedStopTarget } from '../lifecycle/orcad-managed-remote-stop'
import { settleOrcadDecommissionStop } from '../lifecycle/orcad-decommission-stop'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import type { OrcadDecommissionResult } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-decommission'
import {
  describeOrcadLiveWork,
  type OrcadTerminalCensus
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'

type OrcadDecommissionOptions = OrcadSlotOptions & {
  /** Refuse if the host record changed since caller review. */
  record: OrcadActivationRecord
  /** Fresh census must prove no live or uncounted terminals. */
  census: OrcadTerminalCensus
  /** Optional locked recount/release hooks so SSH decommission fences admission inside the activation lock. */
  fencedCensus?: {
    recountCensus: () => Promise<OrcadTerminalCensus>
    releaseIncumbentAdmission: () => Promise<void>
  }
  now?: () => Date
}

type Refusal = Extract<OrcadDecommissionResult, { outcome: 'refused' }>

function refuse(verdict: Refusal['verdict'], code: string, reason: string): Refusal {
  return { outcome: 'refused', verdict, code, reason }
}

function censusRefusal(census: OrcadTerminalCensus): Refusal | null {
  if (census.liveSessions === null) {
    return refuse(
      'unverifiable',
      'orcad_decommission_census_unavailable',
      'The terminal daemon did not answer a session count, so decommissioning could end ' +
        'running work. Retry when the host answers.'
    )
  }
  if (census.liveSessions > 0) {
    return refuse(
      'live',
      'orcad_decommission_terminals_running',
      `This host has ${describeOrcadLiveWork(census.liveSessions, census.liveRelays)}. ` +
        'Close them before decommissioning the server.'
    )
  }
  return null
}

export async function decommissionRemoteOrcad(
  options: OrcadDecommissionOptions
): Promise<OrcadDecommissionResult> {
  const now = options.now ?? ((): Date => new Date())
  return withOrcadActivationLock(
    options,
    async (lock) => {
      const record = await readOrcadActivationRecord(options)
      if (!sameOrcadActivationRecord(record, options.record)) {
        return refuse(
          'unverifiable',
          'orcad_decommission_record_changed',
          'The host activation record changed since it was reviewed. Refresh and try again.'
        )
      }
      const activeVersion = record.active
      if (!activeVersion) {
        return refuse(
          'unverifiable',
          'orcad_decommission_nothing_active',
          'No orcad version is active on this host, so there is nothing to decommission.'
        )
      }
      const census = censusRefusal(options.census)
      if (census) {
        return census
      }
      const target = await readRemoteOrcadManagedStopTarget(options, activeVersion)
      if (target.state === 'refused') {
        return refuse(target.verdict, target.code, target.reason)
      }

      let transaction = createOrcadDecommissionTransaction({
        transactionId: randomUUID(),
        recordBefore: { ...record, active: activeVersion },
        now: now()
      })
      const request = {
        schemaVersion: 1 as const,
        transactionId: transaction.transactionId,
        ...target.context,
        // Idle daemon retirement is best-effort; busy daemons retain their terminals.
        retireIdleDaemon: true as const
      }
      const dispatchStop = async (stillFenced?: () => boolean) => {
        lock.retainOnError()
        const preparedTransaction = transaction
        // Journal exact stop intent before dispatch so recovery can settle the same request.
        transaction = withOrcadDecommissionStopDispatched(transaction, request, now())
        await writeOrcadActivationTransaction(options, transaction)
        if (stillFenced && !stillFenced()) {
          // Stop was never dispatched; restore `prepared` so recovery keeps serving instead of resuming stop.
          transaction = preparedTransaction
          await writeOrcadActivationTransaction(options, preparedTransaction)
          return {
            state: 'withdrawn' as const,
            verdict: 'unverifiable' as const,
            reason:
              'The terminal count may have gone stale before stopping the server. Retry when ready.'
          }
        }
        return settleOrcadDecommissionStop(options, request)
      }
      let settlement: Awaited<ReturnType<typeof settleOrcadDecommissionStop>>
      if (options.fencedCensus) {
        const fenced = await runFencedStop({
          recountCensus: options.fencedCensus.recountCensus,
          releaseIncumbentAdmission: options.fencedCensus.releaseIncumbentAdmission,
          now: () => now().getTime(),
          refuse: censusRefusal,
          prepare: () => writeOrcadActivationTransaction(options, transaction),
          stale: () =>
            refuse(
              'unverifiable',
              'orcad_decommission_census_stale',
              'The terminal count may have gone stale before stopping the server. Retry when ready.'
            ),
          stop: dispatchStop,
          stopMayHaveBeenSent: (stopped) => stopped.state !== 'withdrawn'
        })
        if ('refused' in fenced) {
          return fenced.refused
        }
        settlement = fenced.stopped
      } else {
        await writeOrcadActivationTransaction(options, transaction)
        settlement = await dispatchStop()
      }
      if (settlement.state === 'withdrawn') {
        return refuse(settlement.verdict, 'orcad_decommission_stop_withdrawn', settlement.reason)
      }
      if (settlement.state === 'unsettled') {
        lock.retain()
        return refuse(settlement.verdict, 'orcad_decommission_stop_unsettled', settlement.reason)
      }
      transaction = withOrcadDecommissionProcessExited(transaction, now())
      await writeOrcadActivationTransaction(options, transaction)
      await writeOrcadActivationRecord(options, committedOrcadDecommissionRecord(transaction))
      return {
        outcome: 'decommissioned',
        version: activeVersion,
        retirement: settlement.retirement
      }
    },
    async () => {
      const refusal = await orcadActivationFenceRefusal(options, 'stop')
      return refuse('unverifiable', refusal.code, refusal.reason)
    }
  )
}
