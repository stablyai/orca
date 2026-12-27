import {
  detectAgentStatusFromTitle,
  isQuarterCircleSpinnerOnlyAgentTitle
} from '../../../../shared/agent-status/title/agent-title-status'
import { isOpenCodeNativeTitle } from '../../../../shared/agent-status/title/providers/opencode-terminal-title'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import { recognizeAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import type { RuntimeTerminalAgentPresenceOptions } from './runtime-terminal-agent-presence'
import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalWaitBlockedReason
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import {
  terminalTitleBlocksExplicitAgentStatus,
  getDisplayPromptLifecycle,
  getLatestAgentCandidateTitleInfo,
  getLeafDisplayRecord,
  getPtyDisplayRecord,
  type TitleDisplayClear
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import {
  detectTerminalWaitBlockedReason,
  readBlockedReasonOfTail
} from '../wait/terminal-wait-detection'
import { getTerminalState } from '../wait/terminal-wait-results'
import { readTerminalWaitText } from '../wait/terminal-wait-tail-state'
import { readTuiIdleTail } from '../wait/tui-idle-wait-text'

type StatusFacts = {
  waitBlockedAt: number | null
  title: string | null
  titleStatus: AgentStatus | null
  titleStatusIsLive: boolean
}

export type RuntimeTerminalAgentStatusSnapshot = StatusFacts & { waitText: string }

export type RuntimeTerminalBlockedSnapshot = StatusFacts & {
  blockedReason: RuntimeTerminalWaitBlockedReason | null
}

type WaitTextRecord = Pick<RuntimeLeafRecord, 'tailBuffer' | 'tailPartialLine' | 'tailPreview'>

export type RuntimeTerminalAgentStatusOptions = Pick<
  RuntimeTerminalAgentPresenceOptions,
  'retryForegroundWrappers'
>

type Dependencies = {
  getController(): RuntimePtyController | null
  getLivePty(handle: string): { pty: RuntimePtyWorktreeRecord } | null
  getLiveLeaf(handle: string): { leaf: RuntimeLeafRecord }
  getPrimaryLeaf(ptyId: string): RuntimeLeafRecord | null
  getTabTitle(tabId: string): string | null
  getExplicitStatus(
    handle: string,
    ptyId: string
  ): { status: NonNullable<RuntimeTerminalAgentStatus['status']>; updatedAt: number } | null
  getLifecycleStatus(
    ptyId: string
  ): { status: AgentStatus | null; updatedAt: number } | null | undefined
  isRunning(handle: string, options?: RuntimeTerminalAgentStatusOptions): Promise<boolean>
  shellProvenInFront(ptyId: string): Promise<boolean>
  getTitleDisplayClear(ptyId: string): TitleDisplayClear | null
  /** Stamps blocked text the PTY's throttled scan has not yet judged. */
  flushPendingBlockedStamp(ptyId: string): void
  /** The settled screen when it proves blocked tail text was erased; null keeps the tail. */
  readScreenClearingBlockedTail(ptyId: string, tailText: string): string | null
}

export class RuntimeTerminalAgentStatusQuery {
  private readonly inFlight = new Map<string, Promise<RuntimeTerminalAgentStatus>>()

  constructor(private readonly deps: Dependencies) {}

  async getStatus(
    handle: string,
    options?: RuntimeTerminalAgentStatusOptions
  ): Promise<RuntimeTerminalAgentStatus> {
    // Not shared: it must not wait on a retrying read, nor answer one without the retry.
    if (options?.retryForegroundWrappers === false) {
      return this.readStatus(handle, options)
    }
    const existing = this.inFlight.get(handle)
    if (existing) {
      return existing
    }
    const request = this.readStatus(handle)
    this.inFlight.set(handle, request)
    try {
      return await request
    } finally {
      if (this.inFlight.get(handle) === request) {
        this.inFlight.delete(handle)
      }
    }
  }

  private async readStatus(
    handle: string,
    options?: RuntimeTerminalAgentStatusOptions
  ): Promise<RuntimeTerminalAgentStatus> {
    const ptyId = this.getPtyId(handle)
    // Use display state: stale-spinner clearing leaves foreground evidence to identify agents that exited behind it.
    const clear = this.deps.getTitleDisplayClear(ptyId)
    const terminal = this.getSnapshot(handle, ptyId, clear)
    const explicitStatus = this.deps.getExplicitStatus(handle, ptyId)
    const lifecycle = getDisplayPromptLifecycle(this.deps.getLifecycleStatus(ptyId), clear)
    const blockedByWaitText = detectTerminalWaitBlockedReason(terminal.waitText)
    const liveTitleClearsBlockedText =
      terminal.titleStatusIsLive &&
      terminal.titleStatus !== null &&
      terminal.titleStatus !== 'permission' &&
      !isOpenCodeNativeTitle(terminal.title) &&
      blockedByWaitText !== 'agent-approval-prompt'
    const newestPermissionAt = Math.max(
      explicitStatus?.status === 'permission' ? explicitStatus.updatedAt : -1,
      lifecycle?.status === 'permission' ? lifecycle.updatedAt : -1,
      terminal.waitBlockedAt ?? -1
    )
    const newestClearAt = Math.max(
      explicitStatus && explicitStatus.status !== 'permission' ? explicitStatus.updatedAt : -1,
      lifecycle?.status && lifecycle.status !== 'permission' ? lifecycle.updatedAt : -1
    )
    if (terminal.titleStatus === 'permission' && terminal.titleStatusIsLive) {
      return { handle, isRunningAgent: true, status: 'permission' }
    }
    // Why: a dialog an exited agent left in the tail is not a wait once the host proves the shell in front.
    if (
      blockedByWaitText &&
      (!liveTitleClearsBlockedText || lifecycle?.status === terminal.titleStatus) &&
      (blockedByWaitText === 'agent-approval-prompt' ||
        (newestPermissionAt >= 0 && newestPermissionAt >= newestClearAt))
    ) {
      if (await this.shellProvenInFront(handle, ptyId)) {
        return { handle, isRunningAgent: false, status: null }
      }
      return { handle, isRunningAgent: true, status: 'permission' }
    }
    if (explicitStatus) {
      // Fresh hooks supersede lingering permission titles, but current shell/management proves release.
      const isRunningAgent =
        !terminalTitleBlocksExplicitAgentStatus(terminal.title) &&
        !(await this.terminalHasShellForegroundProcess(handle, ptyId))
      this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
      return {
        handle,
        isRunningAgent,
        status: isRunningAgent ? explicitStatus.status : null
      }
    }
    if (terminal.titleStatus) {
      // OpenCode markers and quarter-circle spinners indicate activity, not identity; resolve foreground/identity separately (STA-4028).
      if (
        isOpenCodeNativeTitle(terminal.title) ||
        isQuarterCircleSpinnerOnlyAgentTitle(terminal.title)
      ) {
        const isRunningAgent = await this.deps.isRunning(handle, options)
        this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
        return {
          handle,
          isRunningAgent,
          status: isRunningAgent ? terminal.titleStatus : null
        }
      }
      return { handle, isRunningAgent: true, status: terminal.titleStatus }
    }

    const isRunningAgent = await this.deps.isRunning(handle, options)
    this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
    return { handle, isRunningAgent, status: null }
  }

  getPtyId(handle: string): string {
    const pty = this.deps.getLivePty(handle)
    if (pty) {
      if (!pty.pty.connected) {
        throw new Error('terminal_gone')
      }
      return pty.pty.ptyId
    }
    const { leaf } = this.deps.getLiveLeaf(handle)
    if (getTerminalState(leaf) !== 'running') {
      throw new Error('terminal_exited')
    }
    if (!leaf.ptyId) {
      throw new Error('terminal_gone')
    }
    return leaf.ptyId
  }

  private assertTerminalAgentStatusPtyBinding(handle: string, expectedPtyId: string): void {
    if (this.getPtyId(handle) === expectedPtyId) {
      return
    }
    // Delayed process evidence belongs to the original PTY; retain stale-handle refusal semantics.
    throw new Error('terminal_handle_stale')
  }

  /** `displayClear` projects the snapshot as display shows it; evidence callers omit it. */
  getSnapshot(
    handle: string,
    expectedPtyId: string,
    displayClear: TitleDisplayClear | null = null
  ): RuntimeTerminalAgentStatusSnapshot {
    return this.readSnapshot(handle, expectedPtyId, displayClear, (record) => ({
      waitText: this.readWaitText(expectedPtyId, record)
    }))
  }

  /** The snapshot for a repeating reader: it reads the tail again only once the pane prints. */
  getBlockedSnapshot(
    handle: string,
    expectedPtyId: string,
    agent: TuiAgent
  ): RuntimeTerminalBlockedSnapshot {
    return this.readSnapshot(handle, expectedPtyId, null, (record) => ({
      blockedReason: this.readKeptBlockedReason(expectedPtyId, record, agent)
    }))
  }

  private readSnapshot<Text extends object>(
    handle: string,
    expectedPtyId: string,
    displayClear: TitleDisplayClear | null,
    readText: (record: WaitTextRecord) => Text
  ): StatusFacts & Text {
    this.deps.flushPendingBlockedStamp(expectedPtyId)
    const live = this.deps.getLivePty(handle)
    if (live) {
      if (!live.pty.connected || live.pty.ptyId !== expectedPtyId) {
        throw new Error('terminal_not_writable')
      }
      const pty = { pty: getPtyDisplayRecord(live.pty, displayClear) }
      const primaryLeaf = this.deps.getPrimaryLeaf(live.pty.ptyId)
      const leaf = primaryLeaf ? getLeafDisplayRecord(primaryLeaf, displayClear) : null
      const leafTitle = leaf
        ? getLatestAgentCandidateTitleInfo(
            { title: leaf.paneTitle, updatedAt: leaf.paneTitleUpdatedAt },
            { title: leaf.lastOscTitle, updatedAt: leaf.lastOscTitleAt }
          )
        : null
      const ptyTitle =
        leafTitle ??
        getLatestAgentCandidateTitleInfo(
          { title: pty.pty.title, updatedAt: pty.pty.titleUpdatedAt },
          { title: pty.pty.lastOscTitle, updatedAt: pty.pty.lastOscTitleAt }
        )
      // Why the text first: a screen that clears blocked text also retires waitBlockedAt.
      const text = readText(pty.pty)
      return {
        ...text,
        waitBlockedAt: pty.pty.waitBlockedAt,
        title: ptyTitle?.title ?? null,
        titleStatus: ptyTitle
          ? detectAgentStatusFromTitle(ptyTitle.title)
          : pty.pty.lastAgentStatus,
        titleStatusIsLive: ptyTitle !== null
      }
    }

    const leaf = getLeafDisplayRecord(this.deps.getLiveLeaf(handle).leaf, displayClear)
    if (getTerminalState(leaf) !== 'running') {
      throw new Error('terminal_exited')
    }
    if (!leaf.ptyId) {
      throw new Error('terminal_gone')
    }
    if (leaf.ptyId !== expectedPtyId) {
      throw new Error('terminal_not_writable')
    }
    const title = getLatestAgentCandidateTitleInfo(
      { title: leaf.paneTitle, updatedAt: leaf.paneTitleUpdatedAt },
      { title: leaf.lastOscTitle, updatedAt: leaf.lastOscTitleAt },
      { title: this.deps.getTabTitle(leaf.tabId), updatedAt: 0 }
    )
    const text = readText(leaf)
    return {
      ...text,
      waitBlockedAt: leaf.waitBlockedAt,
      title: title?.title ?? null,
      titleStatus: title ? detectAgentStatusFromTitle(title.title) : leaf.lastAgentStatus,
      titleStatusIsLive: (title?.updatedAt ?? 0) > 0
    }
  }

  // Why the screen may only clear: the line tail keeps a dialog the TUI erased in place (#24187).
  private readWaitText(ptyId: string, record: WaitTextRecord): string {
    const tailText = readTerminalWaitText(record)
    if (detectTerminalWaitBlockedReason(tailText) === null) {
      return tailText
    }
    return this.deps.readScreenClearingBlockedTail(ptyId, tailText) ?? tailText
  }

  /** The blocked reason {@link readWaitText} would show. */
  private readKeptBlockedReason(
    ptyId: string,
    record: WaitTextRecord,
    agent: TuiAgent
  ): RuntimeTerminalWaitBlockedReason | null {
    const tail = readTuiIdleTail(record, agent)
    const reason = readBlockedReasonOfTail(tail)
    if (reason === null) {
      return null
    }
    const clearing = this.deps.readScreenClearingBlockedTail(ptyId, tail.readRecent())
    return clearing === null ? reason : detectTerminalWaitBlockedReason(clearing)
  }

  private async shellProvenInFront(handle: string, ptyId: string): Promise<boolean> {
    const proven = await this.deps.shellProvenInFront(ptyId)
    this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
    return proven
  }

  private async terminalHasShellForegroundProcess(handle: string, ptyId: string): Promise<boolean> {
    const controller = this.deps.getController()
    if (!controller) {
      return false
    }
    let foregroundProcess: string | null
    try {
      foregroundProcess = await controller.getForegroundProcess(ptyId)
    } catch {
      this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
      return false
    }
    this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
    if (!foregroundProcess || !isShellProcess(foregroundProcess)) {
      return false
    }
    const confirmationController = this.deps.getController()
    if (!confirmationController?.confirmForegroundProcess) {
      return true
    }
    let confirmedProcess: string | null
    try {
      confirmedProcess = await confirmationController.confirmForegroundProcess(ptyId)
    } catch {
      this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
      return true
    }
    this.assertTerminalAgentStatusPtyBinding(handle, ptyId)
    // Why: hook identity is generic; strong provider evidence only needs to
    // prove that some recognized agent still owns this exact PTY.
    return recognizeAgentProcess(confirmedProcess) === null
  }
}
