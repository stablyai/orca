import type { z } from 'zod'
import type { SendParams } from './send-params'
import type { SendRecipientWarning } from './recipient-routing'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { CapturedSentSessionRequest } from './sent-session-request-journal'
import type { SentSessionRequestReceiptKey } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'

type SendParamsInput = z.infer<typeof SendParams>
export type SendReceipt = <T extends object>(
  receipt: T
) => T & { warnings?: SendRecipientWarning[] }

export type SendPointToPointInput = {
  params: SendParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  from: string
  to: string
  dispatchId: string | undefined
  messageRunId: string | undefined
  senderPaneKey: string | undefined
  legacyCoordinatorRunId: string | undefined
  resolveProcessIncarnation: () => string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  revalidateWorkerLifecycle?: () => void
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  markWorkerDoneMutationEffectFree: (() => void) | undefined
  /** A waiting `check --wait` takes this mail, read before it was stored. */
  takenByWaiter: boolean
  sentSessionRequest: CapturedSentSessionRequest | null
  mutationReceiptKey: SentSessionRequestReceiptKey | undefined
  withSendWarnings: SendReceipt
}
