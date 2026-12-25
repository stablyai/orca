import { normalizeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeRendererReloadFence } from '../../../session-graph/renderer-reload-fence'
import { OrcaRuntimeWithPruneMobileSessionTabGroupLayout } from '../../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import { queueTerminalWorkspaceCommand } from '../../../workspaces/lifecycle/workspace-lifecycle-commands'
import type { MailboxDeliveryHold } from '../delivery-hold/mailbox-delivery-hold'
import { MailWakeLaunches } from './mail-wake-launches'
import type { SleptMailRecord } from './mail-wake-obligation'
import { SleepingMail } from './sleeping-mail'
import { readSleepingMailHold } from './sleeping-mail-hold'
import type { SleepingMailScope } from './sleeping-mail-passes'
import type { SleptAgentWakes } from './slept-agent-wakes'
import { SleptPaneRecords } from './slept-pane-records'
import { SleptPaneResumer } from './slept-pane-resume'

export abstract class RuntimeSleepingMail extends OrcaRuntimeWithPruneMobileSessionTabGroupLayout {
  protected abstract readonly sleptAgentWakes: SleptAgentWakes
  protected abstract getPtyRecordForPaneKey(paneKey: string): RuntimePtyWorktreeRecord | null

  protected readonly sleptPaneResumer = new SleptPaneResumer({
    mainHoldsPane: (worktreeId, paneKey) => this.mainHoldsSleptPane(worktreeId, paneKey),
    isGraphReady: () => this.graphStatus === 'ready',
    getNotifier: () => this.notifier,
    startPane: (pane, trigger) => this.ensureRestoredPaneStarted(pane, trigger)
  })

  protected readonly sleptPaneRecords = new SleptPaneRecords(() => this.store)

  private readonly mailWakeLaunches = new MailWakeLaunches({
    getDb: () => this._orchestrationDb,
    getPty: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    isGraphReady: () => this.graphStatus === 'ready',
    processes: {
      readLaunchedAgentForeground: (...args) => this.readLaunchedAgentForeground(...args),
      subscribeToTerminalData: (...args) => this.subscribeToTerminalData(...args),
      readRecentTerminalOutput: (...args) => this.readRecentTerminalOutput(...args),
      launchedAgentHostProvesAgent: (ptyId) => this.launchedAgentHostProvesAgent(ptyId),
      readStartedAt: (...process) => this.terminalRunFacts.readProcessStartedAt(...process)
    },
    readAgentRows: (paneKey) => this.getAgentProviderSessionRowsForPaneFn?.(paneKey) ?? [],
    confirmed: (record) => this.sleepingMail.wake.confirmed(record),
    settled: (paneKey) => this.sleepingMail.publish({ panes: [paneKey] })
  })

  protected readonly sleepingMail = new SleepingMail(
    {
      getDb: () => this._orchestrationDb,
      openDb: () => void this.getExistingOrchestrationDb(),
      getWaiters: (mailbox) => this.messageWaiters.get(mailbox),
      paneOfHandle: (handle) => this.sleptAgents.paneForHandle(handle)?.paneKey ?? null,
      getAgentWakes: () => this.sleptAgentWakes,
      queueWake: (worktreeId, run) =>
        queueTerminalWorkspaceCommand(this, `id:${worktreeId}`, { kind: 'wake', run }),
      sendHeldWorktrees: (change) => this.notifier?.sleepingMailChanged?.(change),
      changes: {
        getCrew: () => this.crewChanges,
        onClientEvent: (listener) =>
          this.onClientEvent(listener, { consumesTerminalSideEffects: false }),
        onAgentRowChanged: (listener) => this.subscribeAgentStatusRowChanges(listener)
      }
    },
    this.sleptPaneRecords,
    this.mailWakeLaunches,
    this.sleptPaneResumer
  )

  protected sleepingMailRecord(paneKey: string): SleptMailRecord | null {
    return this.sleepingMail.record(paneKey)
  }

  protected owesAnySleepingMail(): boolean {
    return this.sleepingMail.owesAny()
  }

  protected publishSleepingMail(scope?: SleepingMailScope): void {
    this.sleepingMail.publish(scope)
  }

  protected requestSleptMailboxWake(mailbox: string, reservedTypes?: ReadonlySet<string>): void {
    this.sleepingMail.request(mailbox, reservedTypes)
  }

  retrySleptMailboxWakes(paneKey?: string, hostEdge?: boolean | string): void {
    this.sleepingMail.retry(paneKey, hostEdge)
  }

  /** Sends the whole held set again, for a window that may have missed changes. */
  resendSleepingMailWorktrees(): void {
    this.sleepingMail.heldWorktrees.resend()
  }

  readSleepingMailHold(mailbox: string): Promise<MailboxDeliveryHold | null> {
    return readSleepingMailHold(mailbox, this.sleepingMail, this.mailWakeLaunches, (record) => {
      // By the record's host and id, so a receipt reads one catalog row.
      const hostId = normalizeExecutionHostId(this.sleptPaneRecords.index.hostOf(record.paneKey))
      return hostId
        ? this.resolvedWorktrees.lookup(hostId, record.worktreeId)?.displayName
        : undefined
    })
  }

  /** Mail that waited on a restoring window can wake its slept pane once the window is ready. */
  override markGraphReady(windowId: number): void {
    const wasReady = this.graphStatus === 'ready'
    super.markGraphReady(windowId)
    if (!wasReady && this.graphStatus === 'ready') {
      queueMicrotask(() => this.retrySleptMailboxWakes())
    }
    this.sleptAgentWakes.graphSettled(wasReady, this.graphStatus === 'ready')
  }

  override markRendererReloadCancelled(
    windowId: number,
    fence: RuntimeRendererReloadFence
  ): boolean {
    const wasReady = this.graphStatus === 'ready'
    const restored = super.markRendererReloadCancelled(windowId, fence)
    this.sleptAgentWakes.graphSettled(wasReady, this.graphStatus === 'ready')
    if (restored) {
      // Changes sent while the reload held notifications were dropped; the kept window needs the whole set.
      this.resendSleepingMailWorktrees()
    }
    return restored
  }
}
