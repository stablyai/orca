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
import { publishTerminalAgentAttention } from '../client/events/terminal-agent-attention-events'
import { isOwnerWorkPane } from '../../bots/team-share/work-person'
import { botIdsForAgentListPanes } from '../../bots/bot-change-notices'
import { readAgentSessionRecordStore } from '../orchestration/addressing/session-lineage/structured-session-lineage'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'

type Runtime = OrcaRuntimeWithAgentTransitions

const OrcaRuntimeSidebarBase: typeof OrcaRuntimeWithAgentTransitions = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? OrcaRuntimeWithSidebarTemporal
  : OrcaRuntimeWithAgentTransitions

export abstract class OrcaRuntimeWithAgentQuestions extends OrcaRuntimeSidebarBase {
  /** Decides when an agent question's asker is told its taker stopped without answering. */
  questionReconciler: QuestionReconciler | null = null
  private stopQuestionReconciler: (() => void) | undefined

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithAgentTransitions>) {
    super(...args)
    // Why here: this layer is in every build's chain (the sidebar-inputs layers are not). Both
    // host-list ownership gates must run unconditionally before any status store attaches, and a
    // window whose session mirrors are parked hears an agent finish or need input through this event.
    this.agentTransitions.isOwnerWorkPane = (paneKey, worktreeId) =>
      isOwnerWorkPane(this, paneKey, worktreeId)
    this.terminalAgentPhonePush.isHostListPane = this.agentTransitions.isHostListPane
    publishTerminalAgentAttention(this.agentTransitions, (event) => this.emitClientEvent(event))
  }

  protected override agentListChangedBotIds(
    paneKeys: ReadonlySet<string> | null
  ): string[] | undefined {
    const bots = this.bots.list()
    if (bots.length === 0) {
      return []
    }
    if (paneKeys === null) {
      return undefined
    }
    let homes: Map<string, string> | null = null
    let store: ReturnType<typeof readAgentSessionRecordStore> | undefined
    const getStore = () => (store === undefined ? (store = readAgentSessionRecordStore()) : store)
    return botIdsForAgentListPanes(paneKeys, {
      hasBots: () => true,
      botOfHomeWorkspace: (worktreeId) => {
        homes ??= new Map(bots.map((bot) => [folderWorkspaceKey(bot.folderWorkspaceId), bot.id]))
        return homes.get(worktreeId) ?? null
      },
      workspaceOfSession: (sessionId) =>
        getStore()?.getRecord(sessionId)?.location.workspaceId ?? null,
      hasSessionRecords: () => getStore() !== null,
      workspaceOfPane: (paneKey) => {
        const rowWorktreeId =
          this.agentTransitions.latestRow(paneKey)?.worktreeId ??
          this.getAgentStatusSnapshotForPaneFn?.(paneKey)?.[0]?.worktreeId
        if (rowWorktreeId) {
          return rowWorktreeId
        }
        const tabId = parsePaneKey(paneKey)?.tabId
        return tabId ? (this.tabs.get(tabId)?.worktreeId ?? null) : null
      },
      botOfSession: (sessionId) => this.botChatTreeIndex?.botOfSession(sessionId) ?? null
    })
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
      terminalOfPty: (ptyId) => this.mailboxTerminals.forPty(ptyId)?.handle ?? null,
      terminalOfPane: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      subscribePtys: (listener) => this.terminalIdentity.handleTouches.listenPty(listener),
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
        const terminal = this.mailboxTerminals.forHandle(handle)
        return terminal
          ? {
              ptyId: terminal.ptyId,
              paneKeys: terminal.paneKeys,
              asking: this.terminalInputHolds.isAwaitingUserInput(terminal.ptyId),
              takesInput: isMailboxTerminalTakingInput(terminal),
              working: terminal.paneKeys.some(
                (paneKey) => this.agentTransitions.phaseOf(paneKey) === 'working'
              )
            }
          : null
      },
      terminalHandingOver: (ptyId) => this.orchestrationMailboxPointerDelivery.handingOver(ptyId),
      shellOpen: (handle) => {
        try {
          const { pty } = this.getTerminalPtyForHandle(handle)
          return pty.connected && isAgentlessPty(pty)
        } catch {
          return false
        }
      },
      botDeleted: (botId) => {
        // Not `bots.list()`: it is also empty while no store is loaded.
        const bots = this.store?.getBots?.()
        return bots !== undefined && !bots.some((bot) => bot.id === botId)
      }
    }
  }

  override onPtyExit(...args: Parameters<Runtime['onPtyExit']>): ReturnType<Runtime['onPtyExit']> {
    // Read first: the exit may drop the handle. A shell taker's questions are decided at its exit.
    const handle = this.handleByPtyId.get(args[0])
    const result = super.onPtyExit(...args)
    if (handle) {
      const decide = () => this.questionReconciler?.terminalChanged(`terminal:${handle}`, false)
      void result.then(decide, decide)
    }
    return result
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
