import { OrcaRuntimeWithGetPtyRecordForPaneKey } from './terminal-pane-mail-routing'
import type { OrchestrationMailboxTerminal } from './mailbox-owner'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { hookLeadTurnState } from '../../../../../shared/agent-status/lifecycle/hook-lead-turn-state'

/** Which live terminal orchestration types mail into, and the handle it is known by. */
export abstract class OrcaRuntimeWithMailboxTerminalIdentity extends OrcaRuntimeWithGetPtyRecordForPaneKey {
  protected readonly parkedKiloMail = new Set<string>()

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithGetPtyRecordForPaneKey>) {
    super(...args)
    this.terminalRunFacts.onInput((ptyId) => {
      if (this.parkedKiloMail.delete(ptyId)) {
        this.armDeliveryRecheck(ptyId)
      }
    })
  }

  protected abstract armDeliveryRecheck(ptyId: string): void
  protected abstract onKiloMailStatusChanged(ptyId: string): void

  protected deferManagedKiloMail(ptyId: string): boolean {
    const launch = this.kiloMailLaunches.get(ptyId)
    return !!launch && (launch.status !== 'idle' || this.parkedKiloMail.has(ptyId))
  }

  protected scheduleMailboxReadinessRetry(
    ptyId: string,
    delay: number,
    retry: (kilo: boolean) => void
  ): void {
    const launch = this.kiloMailLaunches.get(ptyId)
    const typedAtStart = launch ? this.terminalRunFacts.readLastTypedInputAt(ptyId) : null
    const timer = setTimeout(() => {
      this.deliveryRecheckTimersByPtyId.delete(ptyId)
      if (
        launch &&
        launch === this.kiloMailLaunches.get(ptyId) &&
        typedAtStart === this.terminalRunFacts.readLastTypedInputAt(ptyId)
      ) {
        // Input during the delay may still be in the recent-typing veto window.
        this.parkedKiloMail.add(ptyId)
      }
      retry(!!launch)
    }, delay)
    timer.unref?.()
    this.deliveryRecheckTimersByPtyId.set(ptyId, timer)
  }

  registerKiloMailLaunch(ptyId: string, token: string, paneKey: string | null): void {
    if (this.kiloMailLaunches.get(ptyId)?.token === token) {
      return
    }
    this.kiloMailLaunches.set(ptyId, { token, status: null })
    if (paneKey) {
      for (const row of this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? []) {
        this.noteKiloHookStatus(row, ptyId)
      }
    }
  }

  protected noteKiloHookStatus(row: AgentStatusIpcPayload, knownPtyId?: string): void {
    if (
      row.agentType !== 'kilo' ||
      row.restoredUnconfirmed ||
      row.providerSessionOnly ||
      row.connectionId !== null
    ) {
      return
    }
    const ptyId = knownPtyId ?? this.getPtyRecordForPaneKey(row.paneKey)?.ptyId
    const launch = ptyId && this.kiloMailLaunches.get(ptyId)
    if (!ptyId || !launch || row.launchToken !== launch.token) {
      return
    }
    const turn = hookLeadTurnState(row)
    const status = turn === 'done' ? 'idle' : turn
    if (status !== launch.status) {
      launch.status = status
      this.onKiloMailStatusChanged(ptyId)
    }
  }

  /** Whether a waiting `check --wait` takes mail of this type stored for this mailbox, as arrival would. */
  hasMessageWaiterFor(mailbox: string, messageType: string): boolean {
    return [...(this.messageWaiters.get(mailbox) ?? [])].some(
      (waiter) => !waiter.typeFilter || waiter.typeFilter.includes(messageType)
    )
  }

  protected getMailboxTerminalForPaneKey(paneKey: string): OrchestrationMailboxTerminal | null {
    const pty = this.getPtyRecordForPaneKey(paneKey)
    return pty ? this.getOrchestrationMailboxTerminal(pty.ptyId) : null
  }

  /** The terminal orchestration points at its mail, whether or not a window pane shows it. */
  protected getOrchestrationMailboxTerminal(ptyId: string): OrchestrationMailboxTerminal | null {
    const pty = this.ptysById.get(ptyId)
    // Never issue here: a PTY awaiting its handle inventory gets mail once the exported handle is adopted.
    const handle = pty?.connected ? this.getTerminalHandleForPty(ptyId) : undefined
    return pty && handle ? this.buildOrchestrationMailboxTerminal(handle, pty) : null
  }

  protected getOrchestrationMailboxTerminalForHandle(
    handle: string
  ): OrchestrationMailboxTerminal | null {
    try {
      const { pty } = this.getTerminalPtyForHandle(handle)
      return pty.connected ? this.buildOrchestrationMailboxTerminal(handle, pty) : null
    } catch {
      return null
    }
  }

  private buildOrchestrationMailboxTerminal(
    handle: string,
    pty: RuntimePtyWorktreeRecord
  ): OrchestrationMailboxTerminal | null {
    const paneKeys = this.getMailboxPaneKeysForPty(pty)
    const { ptyId } = pty
    const kilo = this.kiloMailLaunches.get(ptyId)
    const lastAgentStatus = kilo ? kilo.status : pty.lastAgentStatus
    const lastAgentStatusObservedLive = kilo
      ? kilo.status !== null
      : pty.lastAgentStatusObservedLive
    return paneKeys.length > 0
      ? { ptyId, handle, paneKeys, lastAgentStatus, lastAgentStatusObservedLive }
      : null
  }

  /** The handle a terminal is known by: its own, else the one its window pane issued. */
  private getTerminalHandleForPty(ptyId: string): string | undefined {
    const handle =
      this.handleByPtyId.get(ptyId) ??
      this.handleByPtyIncarnation.get(ptyId)?.handle ??
      this.getLeavesForPty(ptyId)
        .map((leaf) => this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId)))
        .find((leafHandle) => leafHandle !== undefined)
    // A reload clears records but not the PTY's own handle; naming it needs no record repair.
    const unrecordedOwn =
      handle !== undefined && !this.handles.has(handle) && handle === this.handleByPtyId.get(ptyId)
    try {
      return handle && (unrecordedOwn || this.getTerminalPtyForHandle(handle).pty.ptyId === ptyId)
        ? handle
        : undefined
    } catch {
      return undefined
    }
  }

  /** The panes Runs and Dispatches bind this terminal by: every window pane showing it, else the
   *  pane it records, unless another terminal holds or shares that pane (then no mail is typed). */
  private getMailboxPaneKeysForPty(pty: RuntimePtyWorktreeRecord): string[] {
    const shownIn = this.getLeavesForPty(pty.ptyId)
    if (shownIn.length > 0) {
      return shownIn.map((leaf) => `${leaf.tabId}:${leaf.leafId}`)
    }
    const { paneKey } = this.paneOfPty(pty)
    const pane = parsePaneKey(paneKey ?? '')
    if (!paneKey || (pane && this.leaves.get(this.getLeafKey(pane.tabId, pane.leafId))?.ptyId)) {
      return []
    }
    // A retained predecessor and its replacement can both claim a pane no window shows.
    // Main-owned layout binds panes outside the record index, so only that build scans every PTY.
    const candidates = ORCA_LAYOUT_OWNER_IS_MAIN
      ? this.ptysById.keys()
      : this.terminalIdentity.paneCandidates.ptysForPane(paneKey)
    for (const otherId of candidates) {
      const other = this.ptysById.get(otherId)
      if (other && other !== pty && other.connected && this.paneOfPty(other).paneKey === paneKey) {
        return []
      }
    }
    return [paneKey]
  }
}
