import { takeBackUnreadAnswers } from '../db/owner-messages/owner-answer-withdrawal'
import type {
  RuntimeOrchestration,
  RuntimeOrchestrationDeps
} from '../runtime-orchestration-contract'

type RetirementDeps = Pick<RuntimeOrchestrationDeps, 'records' | 'ptyHost' | 'tabs' | 'usageLimits'>
type AuthorityStore = Pick<
  RuntimeOrchestration,
  'restoredAuthorityOf' | 'forgetRestoredAuthority' | 'retireHookAuthority' | 'openedDb'
>

/** Takes from a terminal the authority its launched agent had.
 *  `confirmedExit`: a command mark finished the launched command (whether its agent quit or
 *  stopped is the host's proof to tell); undefined when the PTY exited. */
export function retireTerminalLaunchAuthority(
  deps: RetirementDeps,
  authority: AuthorityStore,
  ptyId: string,
  confirmedExit?: boolean
): void {
  const { daemonLaunchNotes } = deps.ptyHost()
  const records = deps.records()
  deps.usageLimits().noteAutomaticSwitchPtyExited(ptyId)
  deps.usageLimits().antigravityPaneMoves.forget(ptyId)
  const finishedBefore = records.ptysById.get(ptyId)?.launchEvidence?.kind === 'gone'
  const pty = daemonLaunchNotes.retireHeld(ptyId)
  const receipt = authority.restoredAuthorityOf(ptyId)
  const launch = pty && (pty.launchToken || pty.launchAgent || pty.launchCommandAgent)
  // A restored receipt whose launch already finished retires nothing; an agent typed since is
  // the launchless mark's to prove.
  if (!pty || (!launch && (!receipt || finishedBefore))) {
    // Its agent ended, perhaps while Orca was down: an answer it never read reopens for the owner.
    takeBackUnreadAnswers(authority.openedDb, {}, receipt)
    authority.forgetRestoredAuthority(ptyId)
    daemonLaunchNotes.noticeLaunchlessMark(ptyId, confirmedExit)
    return
  }
  // Collected before the receipt is dropped, which a receipt-only pane's key comes from.
  const paneKeys = records.ptyPaneKeys.collect(ptyId)
  const heldLaunchIdentity = Boolean(pty.launchToken || pty.launchIncarnationId)
  // Before the token goes: an owner's answer this launch never read is for it alone.
  takeBackUnreadAnswers(authority.openedDb, pty, receipt)
  authority.forgetRestoredAuthority(ptyId)
  records.terminalIdentity.setPtyLaunchIdentity(pty, null, null)
  pty.launchAgent = null
  pty.launchCommandAgent = null
  for (const paneKey of paneKeys) {
    authority.retireHookAuthority(paneKey, { confirmedExit: confirmedExit === true })
  }
  if (heldLaunchIdentity) {
    void deps.tabs().refreshAgentSenderAssociations().catch(console.warn)
  }
}
