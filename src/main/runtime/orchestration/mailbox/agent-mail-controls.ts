import { isNewWorkPaused } from '#shared/settings/new-work-pause'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import type { AgentMail, AgentMailDeps } from './agent-mail-contract'
import { createChatMailDelivery } from './chat-mail-delivery'
import { createMailRecipients } from './mail-recipients'
import { HelperMailHandBack } from './notifications/helper-mail-hand-back'
import { MailPointerRepointScheduler } from './notifications/mail-pointer-repoint-scheduler'
import { OrchestrationMailboxNotificationCoordinator } from './notifications/mailbox-notification-coordinator'
import { RunCoordinatorBindRedrive } from './notifications/run-coordinator-bind-redrive'
import { RestoredMail } from './restored-mail'
import { StructuredSessionMail } from './routing/structured-session-mail'
import type { RuntimeMessageWaiter } from './runtime-message-waiters'
import { RuntimeOrchestrationSenderNames } from './senders/runtime-orchestration-sender-names'
import { TerminalMailAdmission } from './terminal-mail-admission'
import { TerminalMailDelivery } from './terminal-mail-delivery'
import { OrchestrationMailboxPointerDelivery } from './terminal-pointer/mailbox-pointer-delivery'
import type { OrchestrationMailboxPointerSubmitTarget } from './terminal-pointer/mailbox-pointer-submit'
import { pointerTerminalAccess } from './terminal-pointer/pointer-terminal-access'
import { agentOrcaCli } from '../workers/launch/orchestration-cli-command'

/** The controllers behind `AgentMailPart`: one mailbox can be a terminal's or a chat's, so each lane asks the other. */
export function createAgentMailControls(
  deps: AgentMailDeps,
  messageArrived: AgentMail['notifyMessageArrived']
) {
  const { orchestration, records, input, resume, workers } = deps
  // Pointers, notifications and restored mail refer to each other, so each reaches the rest only when called.
  const recheck = () => terminalMail.recheck
  const paused = () => isNewWorkPaused(deps.host.store?.getSettings?.())
  const deliver = (handle: string, reservedTypes?: ReadonlySet<string>) =>
    terminalMail.deliverForHandle(handle, reservedTypes)

  const recipients = createMailRecipients(deps, { messageArrived, recheck })
  const { terminals, foreground, mailboxOwner, deliveryTarget } = recipients
  const admission = new TerminalMailAdmission(deps, foreground, deliveryTarget)
  const senderNames = createSenderNames(deps)

  /** Re-read so a replaced process gets no Enter. */
  const submitTarget = (ptyId: string): OrchestrationMailboxPointerSubmitTarget | null => {
    const terminal = terminals.forPty(ptyId)
    const processIncarnation = terminal && records.getTerminalProcessIncarnation(terminal.handle)
    return processIncarnation ? { terminal, processIncarnation } : null
  }

  const terminalPointers = new OrchestrationMailboxPointerDelivery<RuntimeMessageWaiter>({
    wakeSleepingRecipient: (mailbox, reservedTypes) =>
      resume().requestSleptMailboxWake(mailbox, reservedTypes),
    mailboxOwner,
    deliveryTarget,
    getDb: () => orchestration.openedDb,
    getTerminal: (ptyId) => terminals.forPty(ptyId),
    // 'stopping' leaves mail unread without a recheck; lifting the pause offers it again.
    isAgentSettledForDelivery: (ptyId, reserved) =>
      paused() ? 'stopping' : terminalMail.checkSettled(ptyId, reserved),
    isPtyAwaitingUserInput: (ptyId) => input.terminalInputHolds.isAwaitingUserInput(ptyId),
    getMessageWaiters: (mailbox) => input.messageWaiters.get(mailbox),
    getCliCommand: (handle) =>
      agentOrcaCli(orchestration.getTerminalOrchestrationCliTarget(handle)),
    resolveSubmitTarget: submitTarget,
    isLeafPtyProvenAbsent: (ptyId) => records.leafPtyAbsence.isProvenAbsent(ptyId),
    redriveMailbox: deliver,
    ...pointerTerminalAccess(deps, foreground, recheck)
  })

  const chatPointers = createChatMailDelivery(deps, {
    chatOf: (mailbox) => restored.chatOf(mailbox),
    redeliver: deliver,
    notifications: () => notifications,
    senderNames
  })

  const repoints = new MailPointerRepointScheduler(
    (mailbox) => untilDatabaseCloses(() => deliver(mailbox)),
    (mailbox) => untilDatabaseCloses(() => restored.repoint(mailbox))
  )

  const notifications = new OrchestrationMailboxNotificationCoordinator<RuntimeMessageWaiter>({
    mailboxOwner,
    pointerDelivery: terminalPointers,
    structuredPointerDelivery: chatPointers,
    getDb: () => orchestration.openedDb,
    getTerminalForHandle: (handle) => terminals.forHandle(handle),
    getPaneKeyForHandle: (handle) => {
      const record = records.handles.get(handle)
      return record ? `${record.tabId}:${record.leafId}` : undefined
    },
    getMessageWaiters: (mailbox) => input.messageWaiters.get(mailbox),
    hasTerminalHandle: recipients.hasTerminal,
    deliverForHandle: deliver,
    notifyMessageArrived: messageArrived,
    resolveMessageWaiters: (waiters) => input.messageWaiters.resolveNotified(waiters),
    repointScheduler: repoints
  })

  const restored: RestoredMail = new RestoredMail(deps, {
    mailboxOwner,
    repoints,
    deliverToChat: (mailbox, ordinary) => notifications.deliverRestoredForHandle(mailbox, ordinary),
    deliver
  })

  const terminalMail: TerminalMailDelivery = new TerminalMailDelivery(deps, admission, {
    recipients,
    pointers: terminalPointers,
    notifications,
    restoredRedrive: restored.redrive
  })

  const chatMail = new StructuredSessionMail({
    getPointerDelivery: () => chatPointers,
    getModelWait: () => workers().chatWorkerModelWait,
    getTurnStopReportDeps: () => workers().workerTurnStopReportDeps,
    getExistingDb: () => orchestration.getExistingOrchestrationDb(),
    // Recovery's own open publishes an idle edge: that must not lift the terms its pass runs under.
    deliverMailbox: (mailbox) =>
      restored.redrive.delivering(mailbox)
        ? chatPointers.deliverForHandle(mailbox)
        : deliver(mailbox),
    failDispatchOnExit: (handle, paneKey, cause) =>
      workers().failActiveDispatchOnExit(handle, paneKey, cause),
    publishSleepingMail: (scope) => resume().publishSleepingMail(scope)
  })

  const coordinatorBindRedrive = new RunCoordinatorBindRedrive({
    isCurrentDb: (db) => orchestration.openedDb === db,
    isShuttingDown: () => orchestration.orchestrationDatabase.closedForQuit || isHostShuttingDown(),
    getReportDeps: () => workers().workerTurnStopReportDeps,
    notifyWorkerReport: (...report) => notifications.notifyWorkerReport(...report)
  })

  const handBack = new HelperMailHandBack({
    getDb: () => orchestration.openedDb,
    publishSleepingMail: (scope) => resume().publishSleepingMail(scope),
    owesAnySleepingMail: () => resume().owesAnySleepingMail(),
    coordinatorBindRedrive,
    scheduleRepoint: (mailbox) => repoints.schedule(mailbox),
    notifyMessageArrived: messageArrived
  })

  return {
    recipients,
    admission,
    senderNames,
    submitTarget,
    terminalPointers,
    chatPointers,
    repoints,
    notifications,
    restored,
    terminalMail,
    chatMail,
    coordinatorBindRedrive,
    handBack
  }
}

/** What Orca calls whoever sent a message. */
function createSenderNames({ host, orchestration, records, sessions }: AgentMailDeps) {
  return new RuntimeOrchestrationSenderNames({
    getHostScope: (id) =>
      JSON.stringify(orchestration.getOrchestrationDispatchAuthority(id)?.hostScope || undefined) ??
      null,
    getProcessIncarnation: (handle) => records.getTerminalProcessIncarnation(handle),
    getDb: () => orchestration.openedDb,
    getHandleRecord: (handle) => records.handles.get(handle),
    getPtyAgents: (ptyId) => records.ptysById.get(ptyId),
    getTerminalPaneKey: (handle) => records.getTerminalPaneKey(handle),
    getWorkspaceSession: (worktreeId) => sessions.getWorkspaceSessionForWorktree(worktreeId),
    getStore: () => host.store,
    getAgentStatusSnapshot: () => host.inputs.getAgentStatusSnapshot?.() ?? [],
    getAgentStatusSnapshotForPane: (paneKey) =>
      host.inputs.getAgentStatusSnapshotForPane?.(paneKey),
    getTrackedTitle: (ptyId) => records.terminalTitles.display(ptyId)
  })
}

/** An unref'd repoint can outlive the database it reads. */
function untilDatabaseCloses(repoint: () => void): void {
  try {
    repoint()
  } catch {
    // The next database offers this mail again as it opens.
  }
}
