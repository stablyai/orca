import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  activeCreatorDispatch,
  currentImplicitReportMailbox
} from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { resolveRunBoundDispatchRecipient } from './recipient-routing'
import type { SendRecipientWarning } from './send-recipient-warning'

type ImplicitReporting = Pick<DispatchContextRow, 'creator_dispatch_id' | 'run_id'>

function withoutRedirectWarnings(warnings: SendRecipientWarning[]): void {
  for (let i = warnings.length - 1; i >= 0; i--) {
    if (warnings[i]?.code === 'recipient_run_bound_redirect') {
      warnings.splice(i, 1)
    }
  }
}

/** After the last send await, follow the live creator's current Run and drop a stale redirect warning. */
export function refreshImplicitReportSend(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  reporting: ImplicitReporting | undefined
  to: string
  implicitRecipient: boolean
  explicitRunId?: string
  sendWarnings: SendRecipientWarning[]
  addressedDispatchId: string | undefined
  messageRunId: string | undefined
}): {
  to: string
  addressedDispatchId: string | undefined
  messageRunId: string | undefined
} {
  const to = currentImplicitReportMailbox(args.db, args.reporting, args.to, args.implicitRecipient)
  if (!args.implicitRecipient || !args.reporting) {
    return {
      to,
      addressedDispatchId: args.addressedDispatchId,
      messageRunId: args.messageRunId
    }
  }
  const creator = activeCreatorDispatch(args.db, args.reporting)
  if (!creator) {
    withoutRedirectWarnings(args.sendWarnings)
    return {
      to: `run:${args.reporting.run_id}`,
      addressedDispatchId: undefined,
      messageRunId: args.reporting.run_id
    }
  }
  withoutRedirectWarnings(args.sendWarnings)
  const runBound = resolveRunBoundDispatchRecipient(
    args.runtime,
    args.db,
    creator.id,
    args.explicitRunId
  )
  if (runBound) {
    args.sendWarnings.push(runBound.warning)
    return { to: runBound.to, addressedDispatchId: undefined, messageRunId: runBound.runId }
  }
  return {
    to: `dispatch:${creator.id}`,
    addressedDispatchId: creator.id,
    messageRunId: args.reporting.run_id
  }
}
