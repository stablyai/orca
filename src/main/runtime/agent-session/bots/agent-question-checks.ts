import { chatHoldsAgentMail } from '../../../bots/chats/bot-chat-mail-hold'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { watchBotHandoffLimits } from './bot-handoff-limits'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { mailTakerKey, sessionMailTaker } from '../../orchestration/db/messages/mail-taker'
import {
  liveLineageSession,
  type QuestionPartyReads
} from '../../orchestration/mailbox/questions/question-party-facts'
import type { QuestionReconciler } from '../../orchestration/mailbox/questions/question-reconciler'
import { QuestionTakerHolds } from '../../orchestration/mailbox/questions/question-taker-holds'
import {
  installQuestionReconciler,
  type QuestionReconcilerInstall
} from '../../orchestration/mailbox/questions/question-reconciler-install'
import { isMailboxTerminalTakingInput } from '../../orchestration/mailbox/routing/mailbox-owner'
import { agentMainAgentVerdict } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import { waitForStartupPhases } from '../../rpc/startup/startup-phase-wait'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'

/** A start that never brings them all back stops holding the askers. */
const TAKERS_BACK_CAP_MS = 120_000

/** Decides when an agent question's asker is told its taker stopped without answering. */
export class AgentQuestionChecks {
  private reconciler: QuestionReconciler | null = null
  private stop: (() => void) | undefined
  private readonly holds = new QuestionTakerHolds()

  constructor(private readonly deps: RuntimeBotsDeps) {}

  /** Null until a database opens. */
  current(): QuestionReconciler | null {
    return this.reconciler
  }

  /** Holds decisions for `sessionId`'s taker, including before the orchestration DB lazily opens. */
  holdSession(sessionId: string): () => void {
    return this.holds.hold(mailTakerKey(sessionMailTaker(sessionId)))
  }

  /** Follows the questions in a newly opened database, in place of the last one's. */
  start(db: OrchestrationDb, notices: QuestionReconcilerInstall['notices']): void {
    const { mail, records, agents } = this.deps
    this.stop?.()
    const installed = installQuestionReconciler(db, {
      reads: this.partyReads(),
      notices,
      takersBack: waitForStartupPhases([this.takersBack()], TAKERS_BACK_CAP_MS),
      isShuttingDown: isHostShuttingDown,
      holds: this.holds,
      sessionParty: (sessionId) => mailTakerKey(sessionMailTaker(sessionId)),
      terminalOfPty: (ptyId) => mail().mailboxTerminals.forPty(ptyId)?.handle ?? null,
      terminalOfPane: (paneKey) => records.getTerminalHandleForPaneKey(paneKey),
      subscribePtys: (listener) => records.terminalIdentity.handleTouches.listenPty(listener),
      subscribePanes: (listener) => agents.agentTransitions.subscribe(listener)
    })
    this.reconciler = installed.reconciler
    const stopLimits = watchBotHandoffLimits(this.deps.host.service, db)
    this.stop = () => {
      stopLimits()
      installed.stop()
    }
  }

  /** Settles once this start has brought back the terminals and chats the last run left. */
  private async takersBack(): Promise<void> {
    const { orchestration, agents, chats } = this.deps
    const { goneCut } = await chats().structuredAgentSessionLaunchContinuation.done
    await Promise.all([goneCut, agents.agentTransitions.restoredRowsSeeded])
    // Asked last: a backend begins this wait only after the database may have opened.
    await orchestration.startupWorkerAuthority.wait([], TAKERS_BACK_CAP_MS)
  }

  private partyReads(): Omit<QuestionPartyReads, 'chatRunning'> {
    const { mail, input, agents, host, records } = this.deps
    const chatMail = mail().orchestrationStructuredMailboxPointerDelivery
    return {
      liveSession: liveLineageSession,
      chatReceiving: (mailbox) => chatMail.receiving(mailbox),
      chatHandingOver: (mailbox) => chatMail.handingOver(mailbox),
      holdsMail: async (sessionId) =>
        botOfSession(host.service.parts.bots.records, sessionId) !== null &&
        chatHoldsAgentMail(host.service, sessionId),
      terminal: (handle) => {
        const terminal = mail().mailboxTerminals.forHandle(handle)
        if (!terminal) {
          return null
        }
        const { ptyId, paneKeys } = terminal
        const phases = paneKeys.map((paneKey) => agents.agentTransitions.phaseOf(paneKey))
        const asking = input.terminalInputHolds.isAwaitingUserInput(ptyId)
        return {
          ptyId,
          paneKeys,
          asking,
          awaitsPerson: asking || phases.includes('needs-you'),
          takesInput: isMailboxTerminalTakingInput(terminal),
          working: phases.includes('working'),
          succeeded: paneKeys.every((paneKey) => {
            const row = agents.agentTransitions.latestRow(paneKey)
            return row !== null && agentMainAgentVerdict(row) === 'success'
          })
        }
      },
      terminalHandingOver: (ptyId) => mail().orchestrationMailboxPointerDelivery.handingOver(ptyId),
      shellOpen: (handle) => {
        try {
          const { pty } = records.getTerminalPtyForHandle(handle)
          return pty.connected && isAgentlessPty(pty)
        } catch {
          return false
        }
      },
      botDeleted: (botId) => {
        // Not the bot list: it is also empty while no store is loaded.
        const bots = host.store?.getBots()
        return bots !== undefined && !bots.some((bot) => bot.id === botId)
      }
    }
  }
}

function isAgentlessPty(pty: RuntimePtyWorktreeRecord): boolean {
  return (
    pty.launchAgent === null &&
    pty.launchCommandAgent === null &&
    pty.foregroundAgent === null &&
    pty.lastAgentStatus === null &&
    pty.agentSessionOwners.length === 0
  )
}
