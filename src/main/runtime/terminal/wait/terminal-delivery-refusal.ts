import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type { MailboxDeliveryHold } from '../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { mailVerdictAtComposer } from './command-code-mail-composer'
import { readTerminalWaitText } from './terminal-wait-tail-state'
import { evaluateTuiIdle, isTuiIdleReadyVerdict, type TuiIdleVerdict } from './tui-idle-evidence'
import { ptyTuiIdleEvidence, type TuiIdleEvidenceSource } from './tui-idle-evidence-source'

/** Why pointer plus Enter would not be typed into a settled-looking worker terminal now (dialogs and
 *  drafts are checked first); null means it would. Takes the waits' readiness ranking plus a working
 *  verdict: agents queue or steer text sent mid-turn. */
export function terminalDeliveryRefusal(input: {
  verdict: TuiIdleVerdict
  recognizedAgent: boolean
  readScreenInputVeto: () => boolean | null | undefined
}): MailboxDeliveryHold | null {
  const { verdict } = input
  // The ranking vetoes overlays only on ready verdicts; an overlay refuses input mid-turn too.
  // Only a recognized agent queues mid-turn text; an unknown program would read it as stdin.
  if (verdict.kind === 'working') {
    return !input.recognizedAgent
      ? { kind: 'busy-program' }
      : input.readScreenInputVeto() === true
        ? { kind: 'overlay' }
        : null
  }
  if (isTuiIdleReadyVerdict(verdict)) {
    return null
  }
  return verdict.kind === 'blocked'
    ? { kind: 'blocked', reason: verdict.reason }
    : { kind: 'unsettled' }
}

/** The refusal the pane's current evidence ranks to. */
export function rankTerminalDeliveryRefusal(
  source: TuiIdleEvidenceSource,
  pty: RuntimePtyWorktreeRecord,
  recognizedAgent: boolean,
  paneAgent: TerminalAgent | null = null
): MailboxDeliveryHold | null {
  const evidence = ptyTuiIdleEvidence(source, pty, () => readTerminalWaitText(pty))
  // Why no blocked reader or cursor-draft veto: a lingering tail prompt would spin rechecks, and
  // delivery runs `ptyDeliveryHold` first so its capped draft hold owns ready-lane draft checks.
  const ranked = evaluateTuiIdle({
    ...evidence,
    readTailBlockedReason: () => null,
    readComposerHoldsDraft: undefined
  })
  const verdict = mailVerdictAtComposer(ranked, pty, paneAgent, source)
  return terminalDeliveryRefusal({
    verdict,
    recognizedAgent,
    readScreenInputVeto: evidence.readScreenInputVeto
  })
}

/** A wait that accepts mid-turn input settles on a working agent exactly where mail would be typed in. */
export function settlesForMidTurnInput(
  verdict: TuiIdleVerdict,
  ptyId: string,
  source: Pick<TuiIdleEvidenceSource, 'isSettledForDelivery'>
): boolean {
  return verdict.kind === 'working' && source.isSettledForDelivery?.(ptyId) === true
}
