import { ORCAD_FENCED_ACTIVATION_SCHEMA_VERSION } from './orcad-activation-transaction-schema'
import { withoutAbortSignal } from '../install/orcad-remote-runtime-control'
import type { OrcadDeployOptions } from '../install/orcad-remote-deploy'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  createOrcadManagedStopRequest,
  readRemoteOrcadManagedStopTarget
} from '../lifecycle/orcad-managed-remote-stop'
import { errorMessage } from '../../../shared/errors/error-message'
import { countedLockedRecord, type OrcadUpdatePlan } from './orcad-activation-census'
import type { OrcadActivationLockControl } from './orcad-activation-lock'
import type { OrcadActivateTransaction } from './orcad-activation-transaction'
import { writeOrcadActivationTransaction } from './orcad-activation-transaction-store'
import { runFencedStop } from './orcad-fenced-stop'
import type { OrcadSlotIdentity } from './orcad-recovery-slot'
import {
  stopFencedTransactionIncumbent,
  stopTransactionIncumbent
} from './orcad-transaction-incumbent'
import { recountLostInProcessCount } from './orcad-update-plan'

export async function stopOrcadForActivation<Refused>(input: {
  options: OrcadDeployOptions
  incumbent: OrcadSlotIdentity
  transaction: OrcadActivateTransaction
  census: OrcadTerminalCensus
  lock: OrcadActivationLockControl
  now: () => Date
  planFor: (census: OrcadTerminalCensus) => OrcadUpdatePlan
  deferred: (plan: Extract<OrcadUpdatePlan, { action: 'defer' }>) => Refused
  stale: () => Refused
  beginMutating: () => void
  onSignalled: () => void
  remoteDir: string
}) {
  const {
    options,
    incumbent,
    census,
    lock,
    now,
    planFor,
    deferred,
    stale,
    beginMutating,
    onSignalled,
    remoteDir
  } = input
  let { transaction } = input
  const record = transaction.recordBefore
  const target =
    census.activeChatSessions !== undefined
      ? await readRemoteOrcadManagedStopTarget(options, incumbent.version)
      : null
  const stopContext = target?.state === 'ready' && target.fencedManagedStop ? target.context : null
  // Bind the final census to the instance that will actually consume the stop.
  return runFencedStop({
    admissionFenceId: stopContext ? transaction.transactionId : undefined,
    recountCensus: (id) =>
      countedLockedRecord(options, record)
        ? options.recountCensus(id)
        : Promise.reject(new Error('not the incumbent this update counted')),
    releaseIncumbentAdmission: options.releaseIncumbentAdmission,
    now: () => now().getTime(),
    refuse: (recounted) => {
      const plan = recountLostInProcessCount(census, recounted) ?? planFor(recounted)
      if (plan.action === 'defer') {
        return deferred(plan)
      }
      return ((census.activeChatSessions !== undefined ||
        recounted.activeChatSessions !== undefined) &&
        !stopContext) ||
        (stopContext && recounted.activeChatSessions === undefined)
        ? stale()
        : null
    },
    prepare: (deadline) => {
      if (stopContext && deadline !== undefined) {
        lock.retainOnError()
        transaction = {
          ...transaction,
          // Older desktops must retain the recovery fence for a stop they cannot settle.
          schemaVersion: ORCAD_FENCED_ACTIVATION_SCHEMA_VERSION,
          stopRequest: createOrcadManagedStopRequest(
            stopContext,
            transaction.transactionId,
            deadline,
            false
          )
        }
      }
      return writeOrcadActivationTransaction(options, transaction)
    },
    stale,
    stop: async (stillFenced) => {
      try {
        options.beforeIncumbentStop?.()
      } catch (error) {
        return { reason: errorMessage(error), stopMayBeUnderway: false }
      }
      beginMutating()
      const stoppingOptions = withoutAbortSignal(options)
      if (transaction.stopRequest) {
        const stop = await stopFencedTransactionIncumbent(
          stoppingOptions,
          transaction.stopRequest,
          lock,
          stillFenced
        )
        if (!stop) {
          onSignalled()
        }
        return stop
      }
      // A stop that signalled a live process proves the incumbent was serving after all.
      return stopTransactionIncumbent(stoppingOptions, incumbent, lock, onSignalled, remoteDir)
    },
    stopMayHaveBeenSent: (unstopped) => unstopped === null || unstopped.stopMayBeUnderway
  })
}
