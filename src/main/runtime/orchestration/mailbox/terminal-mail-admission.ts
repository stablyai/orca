import { tuiAgentDisplayName } from '#shared/agent-launch/catalog/tui-agent-display-names'
import { isCursorInAgentComposer } from '../../terminal/input/agent-composer-draft-reader'
import { refusesAntigravityTurnStopScreen } from '../../terminal/stop/terminal-turn-stop-antigravity'
import {
  isPaneTakingMail,
  type QuietComposerDeps
} from '../../terminal/wait/statusless-agent-mail-readiness'
import {
  evaluatePtyDeliveryHold,
  type PtyDeliveryHold
} from '../../terminal/wait/terminal-delivery-hold'
import { rankTerminalDeliveryRefusal } from '../../terminal/wait/terminal-delivery-refusal'
import { readTerminalWaitText } from '../../terminal/wait/terminal-wait-tail-state'
import { ptyTuiIdleEvidence } from '../../terminal/wait/tui-idle-evidence-source'
import type { AgentMailDeps } from './agent-mail-contract'
import {
  classifyTerminalMailboxHold,
  isPermanentlyUnreadableHold,
  type ImmediateDeliveryHold,
  type MailboxDeliveryHold
} from './delivery-hold/mailbox-delivery-hold'
import { receiptMailboxOwnershipHold } from './delivery-hold/receipt-mailbox-ownership'
import type { MailForeground } from './routing/mail-foreground'
import type { OrchestrationMailboxDeliveryTarget } from './routing/mailbox-delivery-target'

type DeliveryRefusal = MailboxDeliveryHold | 'no-terminal' | null

/** Whether Orca may type mail into a terminal now, and what holds it when it may not. */
export class TerminalMailAdmission {
  /** What tells a resting agent that reports no status from one that is busy. */
  readonly quietComposer: QuietComposerDeps

  constructor(
    private readonly deps: AgentMailDeps,
    private readonly foreground: MailForeground,
    private readonly deliveryTarget: OrchestrationMailboxDeliveryTarget
  ) {
    const { agents, screens } = deps
    this.quietComposer = {
      getPaneTerminalAgent: (ptyId) => agents.getPaneTerminalAgent(ptyId),
      hostReadsForeground: (ptyId) =>
        agents.launchedAgentHostProvesAgent(ptyId) ||
        agents.launchedAgentHostProvesShellAlone(ptyId),
      readCaughtUpRuledScreen: (ptyId) => screens.terminalScreens.readCaughtUpRuled(ptyId),
      tuiIdleEvidenceSource: agents.tuiIdleEvidenceSource
    }
  }

  /** Agents queue or steer text sent mid-turn, so only dialogs, drafts and unsettled terminals hold
   *  mail. Callers separately require live status evidence. */
  isSettled(ptyId: string): boolean {
    return this.refusal(ptyId) === null
  }

  refusal(ptyId: string, deliveryTakesOver = false): DeliveryRefusal {
    const { records, input } = this.deps
    const pty = records.ptysById.get(ptyId)
    // Why first: Orca pressed this agent's Stop key, and its own typing waits for that turn to end.
    if (pty && input.terminalTurnStops.holds(ptyId, deliveryTakesOver && pty.connected)) {
      return { kind: 'stopping' }
    }
    return this.refusalWithoutStop(ptyId)
  }

  /** A Stop types Esc, which would answer a prompt that ordinary mail can skip. */
  refusesTurnStop(ptyId: string, requireCaughtUpScreen = true): boolean {
    const { records, agents } = this.deps
    const pty = records.ptysById.get(ptyId)
    if (!pty) {
      return true
    }
    const refusal = this.refusalWithoutStop(ptyId)
    const blocked =
      agents.getPaneTerminalAgent(ptyId) === 'antigravity'
        ? this.antigravityRefusesTurnStop(ptyId, refusal, requireCaughtUpScreen)
        : refusal !== null
    return (
      blocked ||
      ptyTuiIdleEvidence(agents.tuiIdleEvidenceSource, pty, () =>
        readTerminalWaitText(pty)
      ).readTailBlockedReason() !== null
    )
  }

  /** Antigravity whose status comes from its hooks only, never from its title. */
  isHookOnlyAntigravity(ptyId: string): boolean {
    const { agents, output } = this.deps
    return (
      agents.getPaneTerminalAgent(ptyId) === 'antigravity' &&
      (output.titleTrackers.get(ptyId)?.programActivity ?? null) === null
    )
  }

  /** What a sender is told of mail that waits: null when the terminal reads and takes it. */
  readHold(
    mailbox: string,
    options?: { immediate?: boolean; ownershipOnly?: boolean }
  ): ImmediateDeliveryHold | null {
    const { records, orchestration } = this.deps
    const terminal = this.deliveryTarget.resolveTerminal(mailbox)
    const ownership =
      terminal && orchestration.openedDb
        ? receiptMailboxOwnershipHold(orchestration.openedDb, terminal, mailbox)
        : null
    const notRead = isPermanentlyUnreadableHold(ownership) ? ownership : null
    if (options?.ownershipOnly) {
      return notRead
    }
    const pty = terminal ? records.ptysById.get(terminal.ptyId) : undefined
    const takingInput = terminal !== null && isPaneTakingMail(terminal, pty, this.quietComposer)
    let refusal = terminal ? this.refusal(terminal.ptyId) : null
    if (!refusal && pty && this.foreground.hasUnprovenHookOwner(pty)) {
      refusal = this.foreground.readHeldHookOwner(pty.ptyId) && { kind: 'busy-program' }
    }
    return classifyTerminalMailboxHold(
      terminal,
      notRead,
      refusal,
      options?.immediate === true,
      takingInput
    )
  }

  /** What on the terminal's screen would take the typed mail as something else. */
  screenHold(ptyId: string, agent = this.foreground.getRecipientAgent(ptyId)): PtyDeliveryHold {
    const { records, input, screens } = this.deps
    return evaluatePtyDeliveryHold({
      ptyId,
      screenHold: input.terminalInputHolds.readForDelivery(ptyId, agent),
      facts: records.terminalRunFacts,
      outputAt: this.deps.agents.reattachedAgentStatus.readOutputClockAt(ptyId),
      providerReadsComposer: () =>
        ['matched', 'missing'].includes(
          input.heldPromptDrafts.verifyDeferredMailPointer(ptyId, '')
        ),
      state: screens.terminalScreens.wholeModel(ptyId),
      hydrationPending: screens.isHydrating(ptyId),
      agent,
      providerHasDraft: input.unsentComposerText.providerScreenHasDraft(ptyId, agent),
      providerHoldsTypedText: () => input.unsentComposerText.isHeld(ptyId),
      reportedDraft: input.terminalInputHolds.readReportedDraft(ptyId, agent),
      showsOwnMailNotice: () => {
        const notice = records.terminalRunFacts.readTypedMailNotice(ptyId)
        return (
          notice !== null &&
          input.heldPromptDrafts.verifyDeferredMailPointer(ptyId, notice) === 'matched'
        )
      }
    })
  }

  /** What holds mail apart from a pressed Stop. */
  private refusalWithoutStop(ptyId: string): DeliveryRefusal {
    const { records, agents, screens } = this.deps
    const pty = records.ptysById.get(ptyId)
    if (!pty) {
      return 'no-terminal'
    }
    // Why: Agent Sleep is stopping this agent; its mail waits for the slept-agent wake, not this process.
    if (records.intentionalPtyStops.isReversibleStopInFlight(ptyId)) {
      return {
        kind: 'asleep',
        agentName: tuiAgentDisplayName(agents.getPaneTerminalAgent(ptyId) ?? '') ?? 'The agent',
        openTab: true,
        waking: true
      }
    }
    const agent = this.foreground.getRecipientAgent(ptyId)
    const hold = this.screenHold(ptyId, agent)
    if (hold) {
      return { kind: hold }
    }
    // Why the cursor: a wrapper and a program that merely runs the agent look alike to the process
    // table, so a hook-named agent takes mid-turn mail only while its own composer is in front.
    const paneAgent = agents.getPaneTerminalAgent(ptyId)
    const recognized =
      paneAgent !== null ||
      (agent !== null &&
        !this.foreground.isHookOwnerStillUnproven(ptyId) &&
        isCursorInAgentComposer(screens.readCaughtUpCursor(ptyId), agent))
    return rankTerminalDeliveryRefusal(agents.tuiIdleEvidenceSource, pty, recognized, paneAgent)
  }

  private antigravityRefusesTurnStop(
    ptyId: string,
    refusal: DeliveryRefusal,
    requireCaughtUpScreen: boolean
  ): boolean {
    const { terminalScreens, trustedScreens } = this.deps.screens
    return refusesAntigravityTurnStopScreen({
      refusalKind: refusal && refusal !== 'no-terminal' ? refusal.kind : refusal,
      caughtUpLines: trustedScreens.read(ptyId)?.lines ?? null,
      readRuledLines: () => terminalScreens.readRuled(ptyId)?.lines ?? null,
      isSynchronizedOutput: !!terminalScreens.wholeModel(ptyId)?.emulator.isSynchronizedOutput,
      hookOnly: this.isHookOnlyAntigravity(ptyId),
      requireCaughtUpScreen
    })
  }
}
