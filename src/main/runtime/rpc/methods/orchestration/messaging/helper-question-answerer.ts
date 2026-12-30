import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { assertCallerHandleMatchesEvidence, orchestrationCallerIdentity } from '../runs/run-scope'

/** The caller's Dispatch when a helper asked this question of it; the Run answers otherwise. */
export function helperQuestionAnswerer(
  runtime: OrcaRuntimeService,
  args: {
    question: MessageRow
    from: string | undefined
    session: OrchestrationEntryCaller | undefined
    evidence: OrchestrationCompatibilityEvidence | undefined
  }
): { dispatchId: string; consumerGeneration: number } | undefined {
  const askedOf = args.question.to_handle.startsWith('dispatch:')
    ? args.question.to_handle.slice('dispatch:'.length)
    : undefined
  if (!askedOf || (!args.from && !args.session)) {
    return undefined
  }
  const handle = args.from ?? ''
  if (args.from) {
    assertCallerHandleMatchesEvidence(runtime, args.from, args.evidence)
  }
  const caller = orchestrationCallerIdentity(runtime, {
    handle,
    session: args.session,
    paneKey: args.session ? undefined : runtime.parts.records.getTerminalPaneKey(handle)
  })
  const own = runtime.parts.orchestration
    .getOrchestrationDb()
    .dispatchLookup.getActiveDispatchForIdentity(caller.address, caller.paneKey ?? undefined)
  return own?.id === askedOf
    ? { dispatchId: own.id, consumerGeneration: own.consumer_generation }
    : undefined
}

/** The chat's address when the question was sent to it by name, outside the asker's Run. Only its own
 *  session proves the caller: anyone can declare a worker's handle in `--from`. */
export function questionAddressee(
  question: MessageRow,
  session: OrchestrationEntryCaller | undefined
): string | undefined {
  const address = sessionCallerOf(session)?.address
  return address === question.to_handle ? address : undefined
}
