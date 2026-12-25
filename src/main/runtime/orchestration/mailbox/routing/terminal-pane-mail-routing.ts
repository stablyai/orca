import type { TerminalIdentityReadContext } from '../../../terminal/query/terminal-identity-read-context'
import { ptyRecordForPaneKey } from '../../../terminal/query/pty-pane-record'
import {
  captureMainSurfacesPtysForPane,
  mainSurfacesPtysForPane
} from '../../../terminal/surface/main-terminal-surfaces'
import type { RuntimeTerminalAgentPresenceOptions } from '../../../terminal/query/runtime-terminal-agent-presence'
import { RuntimeSleepingMail } from './runtime-sleeping-mail'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import { detectAgentStatusFromTitle } from '../../../../../shared/agent-status/title/agent-title-status'
import { isClaudeManagementTitle } from '../../../../../shared/agent-status/title/agent-title-core'
import {
  GENERIC_PROCESS_NAME_AGENTS,
  recognizeAgentProcess
} from '../../../../../shared/agent-status/process/agent-process-recognition'
import { resolveStructuredWorkerAuthority } from '../../terminal-authority/structured-sessions/structured-worker-authority'
import type { StructuredPointerTarget } from '../structured-pointer/structured-mailbox-pointer-delivery'
import { OrchestrationMailboxTerminals } from './mailbox-terminal-identity'
import { StructuredSessionMail } from './structured-session-mail'
import {
  chatMayHoldMailbox,
  structuredMailboxCustody,
  type StructuredMailboxCustody
} from './structured-session-mail-target'
import { SleptAgentPanes } from './slept-agent-panes'
import { SleptAgentWakes } from './slept-agent-wakes'
import { queueTerminalWorkspaceCommand } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import { scanRestoredMailboxes } from './restored-mailbox-scan'
import { resolveTerminalIdentityFromProbes } from '../../../terminal/identity/terminal-identity-probe'
import { physicalWorkspaceOf } from '../../../../../shared/workspace/identity/person-workspace-key'

export abstract class OrcaRuntimeWithGetPtyRecordForPaneKey extends RuntimeSleepingMail {
  readonly sleptAgents = new SleptAgentPanes({
    identity: this.terminalIdentity,
    leafHandles: this.sleptLeafHandles,
    recordIndex: this.sleptPaneRecords.index,
    watchRecords: () => this.sleepingMail.watch(),
    sleepRecordOf: (paneKey) => this.sleepingMailRecord(paneKey),
    getGraphStatus: () => this.graphStatus,
    ptyOfPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    storedPaneBinding: (pane) => this.storedPaneBinding(pane),
    continueLineCursors: (handle, ptyId) => this.terminalLineCursors.continueHandle(handle, ptyId)
  })

  protected readonly sleptAgentWakes = new SleptAgentWakes({
    identity: this.terminalIdentity,
    agents: this.sleptAgents,
    resumer: this.sleptPaneResumer,
    sleepRecordOf: (paneKey) => this.sleepingMailRecord(paneKey),
    ptyOfPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    queueWorkspaceCommand: (workspace, command) =>
      queueTerminalWorkspaceCommand(this, workspace, command),
    waitForTerminal: (handle, options) => this.waitForTerminal(handle, options),
    terminalWait: this.terminalWait
  })

  protected readonly mailboxTerminals = new OrchestrationMailboxTerminals({
    identity: this.terminalIdentity,
    getPtyForPaneKey: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    getPtyForHandle: (handle) => this.getTerminalPtyForHandle(handle).pty,
    getLeavesForPty: (ptyId) => this.getLeavesForPty(ptyId),
    getLeafKey: (tabId, leafId) => this.getLeafKey(tabId, leafId),
    paneKeyOf: (pty) => this.paneOfPty(pty).paneKey
  })

  readonly structuredSessionMail = new StructuredSessionMail({
    getPointerDelivery: () => this.orchestrationStructuredMailboxPointerDelivery,
    getModelWait: () => this.chatWorkerModelWait,
    getTurnStopReportDeps: () => this.workerTurnStopReportDeps,
    getExistingDb: () => this.getExistingOrchestrationDb(),
    // Recovery's own open publishes an idle edge: that must not lift the terms its pass runs under.
    deliverMailbox: (mailbox) =>
      this.restoredMailRedrive.delivering(mailbox)
        ? this.orchestrationStructuredMailboxPointerDelivery.deliverForHandle(mailbox)
        : this.deliverPendingMessagesForHandle(mailbox),
    failDispatchOnExit: (handle, paneKey, cause) =>
      this.failActiveDispatchOnExit(handle, paneKey, cause),
    publishSleepingMail: (scope) => this.publishSleepingMail(scope)
  })

  wakeSleptAgentHandle(
    handle: string,
    bounds: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<string> | null {
    return this.sleptAgentWakes.wake(handle, bounds)
  }

  sleptAgentHandleForPane(paneKey: string | null | undefined): string | null {
    return this.sleptAgents.handleForPane(paneKey)
  }

  /** Agent Sleep never takes an agent owed orchestration mail or one a Dispatch is still handing work to. */
  assertAgentSleepAdmitted(ptyId: string): void {
    const terminal = this.mailboxTerminals.forPty(ptyId)
    if (!terminal) {
      return
    }
    const db = this._orchestrationDb
    const handshake = terminal.paneKeys.some(
      (paneKey) =>
        db?.dispatchLookup.getActiveDispatchForIdentity(terminal.handle, paneKey)?.status ===
        'pending'
    )
    if (handshake || this.orchestrationMailboxNotifications.hasDeliverableMail(terminal)) {
      throw new Error('orchestration_busy')
    }
  }

  protected terminalIdentitySources = () => ({
    handles: this.handles,
    sshTerminals: this.orchestrationSshAttachments.terminals,
    reverse: this.handleByPtyId,
    leaves: this.leaves,
    ptys: this.ptysById,
    capturePaneOf: () => this.captureTerminalPaneReader(),
    leavesForId: (id: string) => this.terminalIdentity.paneCandidates.leavesForId(id),
    capturePtysForPane: () => captureMainSurfacesPtysForPane(this)
  })

  protected getPtyRecordForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null {
    return ptyRecordForPaneKey(
      paneKey,
      {
        leaves: this.leaves,
        ptys: this.ptysById,
        leafKey: (tab, leaf) => this.getLeafKey(tab, leaf),
        capturePaneOf: () => this.captureTerminalPaneReader(),
        leavesForId: (id) => this.terminalIdentity.paneCandidates.leavesForId(id),
        ptysForPane: (pane: string) => mainSurfacesPtysForPane(this, pane)
      },
      context
    )
  }

  protected getPaneKeyForTerminalHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null {
    const pty = this.getLivePtyForHandle(handle, context)?.pty
    const livePaneKey = (context && pty ? context.paneOf(pty) : this.paneOfPty(pty)).paneKey
    if (livePaneKey) {
      return livePaneKey
    }
    const record = this.handles.get(handle)
    if (!record || record.runtimeId !== this.runtimeId || !isTerminalLeafId(record.leafId)) {
      return null
    }
    return makePaneKey(record.tabId, record.leafId)
  }

  /** The workspace a terminal runs in (a teammate's own runs in its Home), as orchestration and
   *  automations address it. */
  getTerminalWorktreeIdForHandle(
    handle: string,
    context?: TerminalIdentityReadContext
  ): string | null {
    const record = this.handles.get(handle)
    const filed =
      this.getLivePtyForHandle(handle, context)?.pty.worktreeId ||
      (record?.runtimeId === this.runtimeId ? record.worktreeId : null)
    return filed ? physicalWorkspaceOf(filed) : null
  }

  protected setPtyManagementTitleFromObservedTitle(
    pty: RuntimePtyWorktreeRecord,
    title: string | null | undefined,
    observedAt: number
  ): void {
    const trimmed = title?.trim()
    if (!trimmed) {
      return
    }
    if (isClaudeManagementTitle(trimmed)) {
      pty.managementTitle = trimmed
      pty.managementTitleAt = observedAt
      return
    }
    if (
      detectAgentStatusFromTitle(trimmed) !== null &&
      observedAt >= (pty.managementTitleAt ?? -1)
    ) {
      pty.managementTitle = null
      pty.managementTitleAt = null
    }
  }

  protected nextTitleObservationSequence(): number {
    this.titleObservationSequence += 1
    return this.titleObservationSequence
  }

  // Agent titles prove presence, but Claude management titles do not imply task activity.
  async isTerminalRunningAgent(
    handle: string,
    options?: RuntimeTerminalAgentPresenceOptions
  ): Promise<boolean> {
    // A slept agent is an idle one to every caller: input wakes it in place.
    return (
      this.sleptAgents.paneForHandle(handle) !== null ||
      this.terminalAgentPresence.isRunning(handle, options)
    )
  }

  async isTerminalRunningSettledPromptAgent(handle: string): Promise<boolean> {
    try {
      const { pty: trackedPty } = this.getTerminalPtyForHandle(handle)
      const { ptyId } = trackedPty
      if (!this.ptyController) {
        return false
      }
      let foregroundProcess = await this.ptyController.getForegroundProcess(ptyId)
      let agent = recognizeAgentProcess(foregroundProcess)?.agent
      // Confirm unfamiliar foreground names (macOS Claude p_comm can be 2.1.258) before downgrading atomic paste to truncating unframed chunks.
      if (agent === undefined && this.ptyController.confirmForegroundProcess) {
        foregroundProcess = await this.ptyController.confirmForegroundProcess(ptyId)
        agent = recognizeAgentProcess(foregroundProcess)?.agent
      }
      // Why every agent: unframed keystrokes can open Pi's `#` completion or answer a trust menu; Dispatch already frames them all.
      // A generic process name alone could be an ordinary tool, so those agents need title or hook evidence.
      const proof = agent && GENERIC_PROCESS_NAME_AGENTS.has(agent) ? null : foregroundProcess
      const presence = { retryForegroundWrappers: false, foregroundProcess: proof }
      if (agent === undefined || !(await this.isTerminalRunningAgent(handle, presence))) {
        return false
      }
      trackedPty.foregroundAgent = agent
      this.releaseScreenIdle(ptyId, agent)
      return true
    } catch {
      return false
    }
  }

  /** Read-only live-agent identity in either lane, without terminal.show's writable-looking pane payload. */
  resolveTerminalIdentity(handle: string) {
    return resolveTerminalIdentityFromProbes(handle, {
      isLiveStructuredWorker: () =>
        Boolean(resolveStructuredWorkerAuthority(handle, this._orchestrationDb)),
      hasLivePty: () => Boolean(this.getLivePtyForHandle(handle)),
      assertLiveLeaf: () => {
        this.getLiveLeafForHandle(handle)
      }
    })
  }

  deliverPendingMessagesForHandle(handle: string, reservedTypes?: ReadonlySet<string>): void {
    this.restoredMailRedrive.taken(handle)
    this.orchestrationMailboxNotifications.deliverForHandle(handle, reservedTypes)
  }

  protected onAgentStatusRowChanged(paneKey: string): void {
    this.agentProjections.orchestrationReply.invalidate()
    const { holds } = this.orchestrationMailboxPointerDelivery
    const ptyId = holds.hasAny() && this.getPtyRecordForPaneKey(paneKey)?.ptyId
    if (ptyId) {
      holds.agentTurnChanged(ptyId)
    }
  }

  forgetStructuredSessionMail(sessionId: string): void {
    this.structuredSessionMail.forget(sessionId)
  }

  withdrawStaleChatMail(touched?: Iterable<string>): void {
    this.structuredSessionMail.withdrawStale(touched)
  }

  /** Resolve every structured-owned mailbox here; declining Run or direct mail would leave both delivery lanes refusing it. */
  protected resolveStructuredMailboxTarget(mailboxHandle: string): StructuredPointerTarget | null {
    const custody = this.structuredMailboxCustody(mailboxHandle)
    return typeof custody === 'object' ? custody : null
  }

  /** Who holds a mailbox, from durable facts: the chat its mail reaches, someone else, or unverifiable now. */
  protected structuredMailboxCustody(mailboxHandle: string): StructuredMailboxCustody {
    return structuredMailboxCustody(mailboxHandle, this._orchestrationDb)
  }

  /** Chats get this mail through the restored-mail redrive, which paces it and starts no agent that
   *  must stay stopped; the timers are for terminals. */
  protected scheduleRestoredMessageRepoints(): void {
    const restored = scanRestoredMailboxes(this._orchestrationDb, this.orchestrationMailboxOwner)
    if (!restored) {
      return
    }
    const { mailboxes, settling } = restored
    mailboxes.forEach((mailbox) => this.mailPointerRepointScheduler.scheduleRestored(mailbox))
    this.restoredMailRedrive.start([...mailboxes].filter(chatMayHoldMailbox), settling)
  }

  protected repointRestoredMessagesForHandle(handle: string): void {
    try {
      // A chat's, or one no store can place yet, is the redrive's.
      if (this.structuredMailboxCustody(handle) === 'elsewhere') {
        this.deliverPendingMessagesForHandle(handle)
      }
    } catch {
      // The unref'd repair can outlive a test/runtime-owned database during shutdown.
    }
  }

  protected repointPendingMessagesForHandle(handle: string): void {
    try {
      this.deliverPendingMessagesForHandle(handle)
    } catch {
      // The unref'd repair can outlive a test/runtime-owned database during shutdown.
    }
  }
}
