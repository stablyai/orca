// The runtime layer that decides when an agent question's asker is told its taker stopped without
// answering: it reads each party's chat, terminal and deliveries for the question reconciler.
import { OrcaRuntimeWithAgentTransitions } from './orca-runtime-agent-transitions'
import { OrcaRuntimeWithSidebarTemporal } from '../sidebar-inputs/orca-runtime-sidebar-temporal'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import {
  installQuestionReconciler,
  type QuestionReconcilerInstall
} from '../orchestration/mailbox/questions/question-reconciler-install'
import type { QuestionReconciler } from '../orchestration/mailbox/questions/question-reconciler'
import {
  liveLineageSession,
  type QuestionPartyReads
} from '../orchestration/mailbox/questions/question-party-facts'
import { mailTakerKey, sessionMailTaker } from '../orchestration/db/messages/mail-taker'
import { isMailboxTerminalTakingInput } from '../orchestration/mailbox/routing/mailbox-owner'
import { terminalPhaseInTurn } from '../orchestration/terminal-authority/release/worker-auto-release-activity'
import {
  AGENT_SMART_KEY_STEP_MS,
  resolveAgentStopWrites
} from '../../../shared/terminal/input/agent-smart-keys'

const OrcaRuntimeSidebarBase: typeof OrcaRuntimeWithAgentTransitions = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? OrcaRuntimeWithSidebarTemporal
  : OrcaRuntimeWithAgentTransitions

export abstract class OrcaRuntimeWithAgentQuestions extends OrcaRuntimeSidebarBase {
  /** Decides when an agent question's asker is told its taker stopped without answering. */
  questionReconciler: QuestionReconciler | null = null
  private stopQuestionReconciler: (() => void) | undefined
  private readonly inFlightTerminalInterrupts = new Set<string>()

  /**
   * Fire the agent's safe Stop key directly to a connected, in-turn worker PTY in O(1) without
   * scanning unrelated PTYs, waiting on endpoint reattach, or interrupting a foreground shell.
   */
  interruptDirectLiveWorkerTerminal(handle: string, mailboxHandle: string): void {
    const ptyId = this.getLivePtyForHandle(handle)?.pty.ptyId ?? this.handles.get(handle)?.ptyId
    const pty = ptyId ? this.ptysById.get(ptyId) : undefined
    if (!ptyId || !pty?.connected) {
      return
    }
    const writes = resolveAgentStopWrites(this.getPaneTerminalAgent(ptyId))
    if (writes.length === 0 || this.inFlightTerminalInterrupts.has(ptyId)) {
      return
    }
    const terminal = this.getOrchestrationMailboxTerminal(ptyId)
    if (
      !terminal ||
      this.orchestrationMailboxOwner.resolve(terminal, mailboxHandle, {
        routeDirectMail: false
      }) !== mailboxHandle
    ) {
      return
    }
    const terminalInTurn =
      (terminal.lastAgentStatusObservedLive &&
        (terminal.lastAgentStatus === 'working' || terminal.lastAgentStatus === 'permission')) ||
      terminal.paneKeys.some((paneKey) =>
        terminalPhaseInTurn(this.agentTransitions.phaseOf(paneKey))
      )
    if (!terminalInTurn) {
      return
    }
    this.inFlightTerminalInterrupts.add(ptyId)
    const release = () => {
      this.inFlightTerminalInterrupts.delete(ptyId)
    }
    const writeSequence = () => {
      const writeStep = (index: number) => {
        if (this.ptysById.get(ptyId)?.connected !== true) {
          release()
          return
        }
        this.ptyController?.write(ptyId, writes[index]!, 'orchestration')
        if (index + 1 < writes.length) {
          setTimeout(() => writeStep(index + 1), AGENT_SMART_KEY_STEP_MS)
        } else {
          release()
        }
      }
      writeStep(0)
    }
    const probe = this.mailForegroundShellProbe(ptyId)
    if (!probe) {
      writeSequence()
      return
    }
    void probe
      .read()
      .then((inShell) => {
        if (inShell) {
          release()
          return
        }
        writeSequence()
      })
      .catch(release)
  }

  protected startQuestionReconciler(
    db: OrchestrationDb,
    notices: QuestionReconcilerInstall['notices']
  ): void {
    this.stopQuestionReconciler?.()
    const installed = installQuestionReconciler(db, {
      reads: this.questionPartyReads(),
      notices,
      sessionParty: (sessionId) => mailTakerKey(sessionMailTaker(sessionId)),
      terminalOfPty: (ptyId) => this.getOrchestrationMailboxTerminal(ptyId)?.handle ?? null,
      terminalOfPane: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      subscribePanes: (listener) => this.agentTransitions.subscribe(listener)
    })
    this.questionReconciler = installed.reconciler
    this.stopQuestionReconciler = installed.stop
  }

  private questionPartyReads(): Omit<QuestionPartyReads, 'chatRunning'> {
    const structured = this.orchestrationStructuredMailboxPointerDelivery
    return {
      liveSession: liveLineageSession,
      chatReceiving: (mailbox) => structured.receiving(mailbox),
      chatHandingOver: (mailbox) => structured.handingOver(mailbox),
      terminal: (handle) => {
        const terminal = this.getOrchestrationMailboxTerminalForHandle(handle)
        return terminal
          ? {
              ptyId: terminal.ptyId,
              paneKeys: terminal.paneKeys,
              asking: this.isPtyAwaitingUserInput(terminal.ptyId),
              takesInput: isMailboxTerminalTakingInput(terminal),
              working: terminal.paneKeys.some(
                (paneKey) => this.agentTransitions.phaseOf(paneKey) === 'working'
              )
            }
          : null
      },
      terminalHandingOver: (ptyId) => this.orchestrationMailboxPointerDelivery.handingOver(ptyId)
    }
  }
}
