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
import {
  createOrcadManagedStopRequest,
  readRemoteOrcadManagedStopTarget
} from '../lifecycle/orcad-managed-remote-stop'
import { settleOrcadDecommissionStop } from '../lifecycle/orcad-decommission-stop'
import type { OrcadSlotOptions } from '../activation/orcad-recovery-slot'
import type { OrcadDecommissionResult } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-decommission'
import {
  ORCAD_UPDATE_ADMISSION_FENCE_MS,
  type OrcadTerminalCensus
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import type { OrcadTerminalCensusRequestOptions } from '../lifecycle/orcad-terminal-census-client'

type OrcadDecommissionOptions = OrcadSlotOptions & {
  /** Refuse if the host record changed since caller review. */
  record: OrcadActivationRecord
  /** Fresh census must prove no live or uncounted terminals. */
  census: OrcadTerminalCensus
  fencedCensus?: (options: OrcadTerminalCensusRequestOptions) => Promise<OrcadTerminalCensus>
  /** An explicit WSL stop must stop only the instance authenticated over its bridge. */
  expectedRuntimeId?: string
  requireFencedStop?: boolean
  now?: () => Date
}

type Refusal = Extract<OrcadDecommissionResult, { outcome: 'refused' }>

function refuse(verdict: Refusal['verdict'], code: string, reason: string): Refusal {
  return { outcome: 'refused', verdict, code, reason }
}

function censusRefusal(census: OrcadTerminalCensus): Refusal | null {
  if (census.chatSessions === null) {
    return refuse(
      'unverifiable',
      'orcad_decommission_census_unavailable',
      'Orca could not verify that the server has no running chats.'
    )
  }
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
      `${census.liveSessions} terminal${census.liveSessions === 1 ? ' is' : 's are'} still ` +
        'running on this host. Close them before decommissioning the server.'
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
      if (options.expectedRuntimeId && options.expectedRuntimeId !== target.context.runtimeId) {
        return refuse(
          'unverifiable',
          'orcad_wsl_host_serving_instance_unproven',
          'The serving Orca server changed before it could be stopped.'
        )
      }

      let transaction = createOrcadDecommissionTransaction({
        transactionId: randomUUID(),
        recordBefore: { ...record, active: activeVersion },
        now: now()
      })
      const prepared = transaction
      const prepare = () => writeOrcadActivationTransaction(options, prepared)
      const stale = (): Refusal =>
        refuse(
          'unverifiable',
          'orcad_decommission_census_stale',
          'The terminal count may have gone stale before stopping the server. Retry when ready.'
        )
      const dispatch = async (admissionDeadline?: number, stillFenced?: () => boolean) => {
        lock.retainOnError()
        const stopRequest = createOrcadManagedStopRequest(
          target.context,
          transaction.transactionId,
          admissionDeadline
        )
        // Persist the exact request before the command may deliver it.
        transaction = withOrcadDecommissionStopDispatched(prepared, stopRequest, now())
        await writeOrcadActivationTransaction(options, transaction)
        if (stillFenced && !stillFenced()) {
          await prepare()
          return { state: 'stale' as const }
        }
        return settleOrcadDecommissionStop(options, stopRequest, stillFenced)
      }
      let settlement: Awaited<ReturnType<typeof dispatch>>
      const count = options.fencedCensus
      if (options.requireFencedStop && (!target.fencedManagedStop || !count)) {
        return refuse(
          'unverifiable',
          'orcad_decommission_fence_unavailable',
          'The serving Orca server could not fence work for this stop.'
        )
      }
      if (target.fencedManagedStop && count) {
        const fenced = await runFencedStop({
          admissionFenceId: transaction.transactionId,
          recountCensus: (admissionFenceId) =>
            count({ admissionFenceId, closeAdmissionForMs: ORCAD_UPDATE_ADMISSION_FENCE_MS }),
          releaseIncumbentAdmission: async (admissionFenceId) => {
            await count({ admissionFenceId, closeAdmissionForMs: 0 })
          },
          now: () => now().getTime(),
          refuse: (recount) => censusRefusal(recount) ?? fencedCensusRefusal(recount),
          prepare,
          stale,
          stop: (stillFenced, deadline) => dispatch(deadline, stillFenced),
          stopMayHaveBeenSent: (result) => result.state === 'unsettled' || result.state === 'exited'
        })
        if ('refused' in fenced) {
          return fenced.refused
        }
        settlement = fenced.stopped
      } else {
        await prepare()
        settlement = await dispatch()
      }
      if (settlement.state === 'stale') {
        return stale()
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

function fencedCensusRefusal(census: OrcadTerminalCensus): Refusal | null {
  if (!census.admissionClosedUntil || census.chatSessions == null) {
    return refuse(
      'unverifiable',
      'orcad_decommission_census_unavailable',
      'The server could not fence new launches and count live work. Retry when the host answers.'
    )
  }
  if (census.chatSessions > 0) {
    return refuse(
      'live',
      'orcad_decommission_chats_running',
      'Chats are still running on this host. Close them before decommissioning the server.'
    )
  }
  return null
}
