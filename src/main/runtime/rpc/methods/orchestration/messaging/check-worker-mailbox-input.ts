import type { MessageType } from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { CheckMailReconciliation } from './check-mail-reconciliation'
import type { OrchestrationSessionCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { CheckParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import type { z } from 'zod'
import type { RemintedWorkerReporter } from '../../../../orchestration/workers/reports/reminted-worker-reporter'

type CheckParamsInput = z.infer<typeof CheckParams>
type ActiveDispatch = NonNullable<
  ReturnType<OrchestrationDb['dispatchLookup']['getActiveDispatchForIdentity']>
>
type RemoteAttachment = NonNullable<
  ReturnType<OrchestrationDb['remoteStops']['findActiveRemoteAttachmentForPane']>
>

export type WorkerMailboxCheckInput = {
  params: CheckParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  handle: string
  paneKey: string | undefined
  typeFilter: MessageType[] | undefined
  signal: AbortSignal | undefined
  reconciliation: CheckMailReconciliation
  revalidateCaller?: () => void
  reader: OrchestrationSessionCaller | undefined
  activeDispatch: ActiveDispatch | undefined
  remoteAttachment: RemoteAttachment | undefined
  /** The caller's process, re-read at each fence; a restart-reissued handle supplies its recovered one. */
  processIncarnation: () => string | null
  /** A restart-reissued caller recovered to this local Dispatch: still its exact recorded process. */
  recoveredLocalProcessCurrent?: () => boolean
  /** The Dispatch and terminal a restart-reissued caller was recovered as at entry. */
  recovered?: RemintedWorkerReporter | null
  wakeTypes?: MessageType[]
  revalidateConsumer?: () => void
  deferDelivery?: () => boolean
  recordMutationReceipt?: (receipt: unknown) => void
  /** An ack the enclosing Run check already applied, reported when this check applied none. */
  runAcknowledged?: string
  /** The caller's --ack came without --wait, so this check takes no new mail. */
  acknowledgeOnly?: boolean
}
