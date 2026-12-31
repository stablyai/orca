import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { TerminalRecordsPart } from '../../../../terminal/records/terminal-records-part'
import { resolveRemintedWorkerReporter } from '../../../../orchestration/workers/reports/reminted-worker-reporter'

/** Whether Orca worked out for itself that the caller is `from`: a chat session or paired
 *  coordinator it resolved, or a terminal whose launch secret matches that pane. */
export function isCallerUnverified(
  runtime: {
    parts: {
      orchestration: Pick<
        RuntimeOrchestrationPart,
        'verifyOrchestrationCompatibilityCaller' | 'getOrchestrationDb'
      >
      records: Pick<
        TerminalRecordsPart,
        | 'getTerminalHandleForPaneKey'
        | 'getTerminalPaneKey'
        | 'getTerminalProcessIncarnation'
        | 'resolveTerminalHandleByProcessIncarnation'
      >
    }
  },
  from: string,
  /** The pane Orca itself resolved for `from`, never one the request named. */
  fromPaneKey: string | null | undefined,
  context: {
    orchestrationCaller?: OrchestrationEntryCaller
    orchestrationCompatibilityEvidence?: OrchestrationCompatibilityEvidence
  }
): boolean {
  const caller = context.orchestrationCaller
  // A paired Orca speaks for many callers, so it says whether it worked this one out.
  if (caller?.kind === 'peer') {
    return !caller.callerKnown
  }
  // A resolved caller has already replaced `from`, or had its other names refused.
  if (caller) {
    return false
  }
  const evidence = context.orchestrationCompatibilityEvidence
  const prove = (claim: OrchestrationCompatibilityEvidence | undefined) =>
    runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(claim, {
      currentRuntimeLaunchSufficient: true
    })
  let proven = prove(evidence)
  // A restarted runtime reissues a surviving terminal's handle; its pane and secret still prove it.
  if (!proven && evidence?.paneKey && from === evidence.terminalHandle) {
    const current = runtime.parts.records.getTerminalHandleForPaneKey(evidence.paneKey)
    proven = current ? prove({ ...evidence, terminalHandle: current }) : null
    // The old handle resolves to no pane, so only a worker record of it can tie it to this one. The
    // handle the request names is not proof by itself.
    const db = proven && runtime.parts.orchestration.getOrchestrationDb()
    if (db && resolveRemintedWorkerReporter(runtime, db, { from, evidence })) {
      return false
    }
  }
  return !(proven && (from === proven.terminalHandle || fromPaneKey === proven.paneKey))
}
