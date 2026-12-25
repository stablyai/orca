import type { SleptAgentWakes } from './slept-agent-wakes'
import type { SleptMailboxWake } from './slept-mailbox-wake'
import { mailWakeObligation, type SleptMailRecord } from './mail-wake-obligation'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { MailboxDeliveryHold } from '../delivery-hold/mailbox-delivery-hold'
import { OrcaRuntimeWithPruneMobileSessionTabGroupLayout } from '../../../session-lifecycle/projection/prune-mobile-session-tab-group-layout'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import type { MailWakeInvocations } from './mail-wake-invocations'
import type { MailWakeAttempts } from './mail-wake-attempts'
import type { SleepingMailRecordIndex } from './sleeping-mail-record-index'
import type { RuntimeRendererReloadFence } from '../../../session-graph/renderer-reload-fence'
import { normalizeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export abstract class RuntimeMailWakeAdmission extends OrcaRuntimeWithPruneMobileSessionTabGroupLayout {
  protected abstract readonly mailWakeInvocations: MailWakeInvocations
  protected abstract readonly mailWakeAttempts: MailWakeAttempts
  protected abstract settleMailWakeAttempt(record: SleptMailRecord): void
  protected abstract hasSleepingMailForPane(paneKey: string): boolean
  protected abstract sleepingMailRecord(paneKey: string): SleptMailRecord | null
  protected abstract readonly sleepingRecordIndex: SleepingMailRecordIndex
  protected abstract readonly sleptMailboxWake: SleptMailboxWake
  protected abstract readonly sleptAgentWakes: SleptAgentWakes
  protected abstract watchSleepingMail(): void
  protected abstract owesAnySleepingMail(): boolean
  protected abstract getPtyRecordForPaneKey(paneKey: string): RuntimePtyWorktreeRecord | null

  async readSleepingMailHold(mailbox: string): Promise<MailboxDeliveryHold | null> {
    this.watchSleepingMail()
    if (!this.owesAnySleepingMail()) {
      return null
    }
    const record = this.sleptMailboxWake.batch(mailbox)?.record
    if (!record || !mailWakeObligation(record)) {
      return null
    }
    const attempt = record.mailWake?.attempt
    const matchingAttempt = () => {
      const pty = this.getPtyRecordForPaneKey(record.paneKey)
      return (
        !!attempt &&
        pty?.connected === true &&
        pty.ptyId === attempt.ptyId &&
        pty.incarnationId === attempt.incarnationId &&
        pty.launchToken === attempt.launchToken &&
        pty.launchIncarnationId === attempt.incarnationId &&
        pty.worktreeId === record.worktreeId &&
        pty.connectionId === (record.connectionId ?? null) &&
        this.terminalRunFacts.readProcessStartedAt(attempt.ptyId, attempt.incarnationId) !== null
      )
    }
    const foreground =
      attempt && matchingAttempt()
        ? await this.readLaunchedAgentForeground(attempt.ptyId, record.agent)
        : 'unknown'
    const current = matchingAttempt() && this.sleepingMailRecord(record.paneKey) === record
    const ended = this.mailWakeInvocations.ended(record)
    const liveShell = current && ended && foreground === 'shell'
    const failed = this.sleptMailboxWake.failedToWake(record)
    const waking = mailWakeObligation(record) === 'automatic' && !failed
    const resuming = current && !ended && foreground === 'agent'
    return {
      kind: 'asleep',
      waking,
      resuming,
      agentName: TUI_AGENT_DISPLAY_NAMES[record.agent],
      openTab: record.restoreOnTabOpenOnly === true,
      failed,
      liveShell,
      // Only the open-it-yourself wording names the workspace, and not when it says "its tab".
      workspaceName:
        waking || resuming || liveShell || (!failed && record.restoreOnTabOpenOnly === true)
          ? undefined
          : this.sleepingRecordWorkspaceName(record)
    }
  }

  /** The record's workspace by its host and id, so a receipt reads one catalog row. */
  private sleepingRecordWorkspaceName(record: SleptMailRecord): string | undefined {
    const hostId = normalizeExecutionHostId(this.sleepingRecordIndex.hostOf(record.paneKey))
    return hostId
      ? this.resolvedWorktrees.lookup(hostId, record.worktreeId)?.displayName
      : undefined
  }

  protected confirmMailWake(record: SleptMailRecord): void {
    this.mailWakeInvocations.confirm(record)
    this.sleptMailboxWake.confirmed(record)
    this.settleMailWakeAttempt(record)
  }

  /** The process a wake launched is gone (once the window has restored its panes, a missing one
   *  counts too); its mail stays queued in the database for the agent's next run. */
  protected mailWakeLost(record: SleptMailRecord): boolean {
    const launch = record.mailWake?.attempt
    const pty = this.getPtyRecordForPaneKey(record.paneKey)
    return (
      !!launch &&
      (this.mailWakeInvocations.ended(record) ||
        (pty
          ? pty.connected !== true || pty.launchToken !== launch.launchToken
          : this.graphStatus === 'ready'))
    )
  }

  /** Agents that report no hook until their first turn confirm by their launched process instead. */
  protected async probeMailWakeForeground(paneKey: string, signal: AbortSignal): Promise<void> {
    for (const delay of [1_000, 2_000, 4_000, 8_000, 12_000]) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      const record = this.mailWakeAttempts.get(paneKey)
      const launched = record && this.mailWakeAttempts.stampLaunch(record)
      const launch = launched?.mailWake?.attempt
      const pty = this.getPtyRecordForPaneKey(paneKey)
      if (signal.aborted || !launched) {
        return
      }
      // Hosts that can't prove an agent from its process (Windows) wait for the agent's own report.
      if (launch && this.launchedAgentHostProvesAgent(launch.ptyId) === false) {
        return
      }
      if (
        launch &&
        pty?.connected === true &&
        pty.ptyId === launch.ptyId &&
        pty.incarnationId === launch.incarnationId &&
        (await this.readLaunchedAgentForeground(launch.ptyId, launched.agent)) === 'agent' &&
        !signal.aborted &&
        this.mailWakeAttempts.get(paneKey) === launched
      ) {
        this.confirmMailWake(launched)
        return
      }
    }
  }

  private publishedHeldVersion = -1
  private heldPublishQueued = false
  /** The window refused the last send; nothing more is built until it asks for the whole set again. */
  private heldDeliveryRefused = false

  /** The workspaces holding mail for a sleeper: at most once per tick, only what changed after the first. */
  protected publishHeldWorktrees(): void {
    if (this.heldPublishQueued) {
      return
    }
    this.heldPublishQueued = true
    queueMicrotask(() => {
      this.heldPublishQueued = false
      this.sendHeldWorktrees()
    })
  }

  private sendHeldWorktrees(): void {
    if (this.heldDeliveryRefused) {
      return
    }
    const wake = this.sleptMailboxWake
    const full = this.publishedHeldVersion === -1
    if (!full && this.publishedHeldVersion === wake.heldVersion) {
      return
    }
    this.publishedHeldVersion = wake.heldVersion
    const change = wake.heldWorkspaces.takeChanges()
    const changed = change.held.length > 0 || change.released.length > 0
    const delivered = full
      ? this.notifier?.sleepingMailChanged?.({ worktreeIds: wake.heldWorktrees() })
      : changed && this.notifier?.sleepingMailChanged?.(change)
    if (delivered === false && (full || changed)) {
      // The window dropped it; its recovery (load finished, reload cancelled, resubscribe) asks for the whole set.
      this.publishedHeldVersion = -1
      this.heldDeliveryRefused = true
    }
  }

  /** The next publication sends the whole set, for a window that (re)loaded. */
  protected resetHeldWorktreesPublication(): void {
    this.publishedHeldVersion = -1
  }

  /** Sends the whole held set again, for a window that may have missed changes. */
  resendSleepingMailWorktrees(): void {
    this.heldDeliveryRefused = false
    this.resetHeldWorktreesPublication()
    this.publishHeldWorktrees()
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
