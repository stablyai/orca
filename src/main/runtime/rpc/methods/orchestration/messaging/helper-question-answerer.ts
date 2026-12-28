import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { MessageRow } from '../../../../orchestration/db/orchestration-records'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { assertCallerHandleMatchesEvidence, orchestrationCallerIdentity } from '../runs/run-scope'

type QuestionReplier = {
  question: MessageRow
  from: string | undefined
  session: OrchestrationEntryCaller | undefined
  evidence: OrchestrationCompatibilityEvidence | undefined
}

/** The replying party, once a declared handle matches its evidence; undefined when none is named. */
function replierIdentity(runtime: OrcaRuntimeService, args: QuestionReplier) {
  if (!args.from && !args.session) {
    return undefined
  }
  const handle = args.from ?? ''
  if (args.from) {
    assertCallerHandleMatchesEvidence(runtime, args.from, args.evidence)
  }
  return orchestrationCallerIdentity(runtime, {
    handle,
    session: args.session,
    paneKey: args.session ? undefined : runtime.getTerminalPaneKey(handle)
  })
}

/** The caller's Dispatch when a helper asked this question of it; the Run answers otherwise. */
export function helperQuestionAnswerer(
  runtime: OrcaRuntimeService,
  args: QuestionReplier
): { dispatchId: string; consumerGeneration: number } | undefined {
  const askedOf = args.question.to_handle.startsWith('dispatch:')
    ? args.question.to_handle.slice('dispatch:'.length)
    : undefined
  const caller = askedOf ? replierIdentity(runtime, args) : undefined
  if (!caller) {
    return undefined
  }
  const own = runtime
    .getOrchestrationDb()
    .dispatchLookup.getActiveDispatchForIdentity(caller.address, caller.paneKey ?? undefined)
  return own && own.id === askedOf
    ? { dispatchId: own.id, consumerGeneration: own.consumer_generation }
    : undefined
}

/** The caller's address when the question was sent to it by name, outside the asker's Run. */
export function questionAddressee(
  runtime: OrcaRuntimeService,
  args: QuestionReplier
): string | undefined {
  const caller = /^(run|dispatch):/.test(args.question.to_handle)
    ? undefined
    : replierIdentity(runtime, args)
  return caller?.address === args.question.to_handle ? caller.address : undefined
}
