import { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { OrcaRuntimeWithControllerKnowsPtyIsLive } from './terminal-input-dispatch'
import type {
  RuntimeTerminalAgentStatus,
  RuntimeTerminalInteractiveWait
} from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { TerminalWaitPermissionInputs } from '../wait/interactive-wait-evidence'
import type {
  RuntimeTerminalAgentStatusOptions,
  RuntimeTerminalAgentStatusSnapshot
} from '../query/runtime-terminal-agent-status-query'
import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { hasCompatibleAgentTitleIdentity } from '../../../../shared/agent-status/title/agent-title-owner'
import { recognizeAgentProcess } from '../../../../shared/agent-status/process/agent-process-recognition'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import { AgentPromptActivities } from './agent-prompt-activities'
import { InteractiveWaitEvidence } from '../wait/interactive-wait-evidence'
import { TerminalInteractiveWaits } from '../wait/terminal-interactive-wait'
import { resolvePtyWriteHostPlatform } from './pty-write-host-platform'
import { isShellInFront } from './terminal-command-paint-record'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'

export abstract class OrcaRuntimeWithTerminalAgentStatus extends OrcaRuntimeWithControllerKnowsPtyIsLive {
  protected abstract getPaneKeyForTerminalHandle(handle: string): string | null

  async getTerminalAgentStatus(
    handle: string,
    options?: RuntimeTerminalAgentStatusOptions
  ): Promise<RuntimeTerminalAgentStatus> {
    // A restored permission wait reads its screen first, so a dialog answered after the restart lifts it (#35962).
    await this.restoredAgentDialogs.refreshWait(handle, this.getTerminalAgentStatusPtyId(handle))
    return this.terminalAgentStatus.getStatus(handle, options)
  }

  protected getTerminalAgentStatusPtyId(handle: string): string {
    return this.terminalAgentStatus.getPtyId(handle)
  }

  protected getTerminalAgentStatusSnapshot(
    handle: string,
    expectedPtyId: string,
    waitTextOverride?: string
  ): RuntimeTerminalAgentStatusSnapshot {
    const snapshot = this.terminalAgentStatus.getSnapshot(handle, expectedPtyId)
    return waitTextOverride === undefined ? snapshot : { ...snapshot, waitText: waitTextOverride }
  }

  protected shouldDelayPtyBackedMobileSnapshotForForegroundAgent(
    pty: RuntimePtyWorktreeRecord,
    title: string
  ): boolean {
    return (
      !pty.launchAgent && pty.foregroundAgent === null && hasCompatibleAgentTitleIdentity(title)
    )
  }

  protected async recheckHookAgentPresenceForPty(
    ptyId: string,
    exitedSince?: number,
    paneKeys: Iterable<string> = this.collectAgentStatusPaneKeysForPty(ptyId)
  ): Promise<'live' | 'unverifiable' | 'exited' | null> {
    if (!this.checkHookAgentPresenceFn) {
      return null
    }
    const verdicts = await Promise.all(
      Array.from(paneKeys, (paneKey) =>
        // SAFETY: Keep the original TypeError if collecting pane keys invalidates this callback.
        exitedSince === undefined
          ? this.checkHookAgentPresenceFn!(paneKey)
          : this.checkHookAgentPresenceFn!(paneKey, exitedSince)
      )
    )
    if (verdicts.includes('live')) {
      return 'live'
    }
    if (verdicts.includes('unverifiable')) {
      return 'unverifiable'
    }
    return verdicts.includes('exited') ? 'exited' : null
  }

  protected confirmPtyAgentExit(ptyId: string, recoverCompletedHook = false): void {
    const current = this.ptysById.get(ptyId)
    const incarnation = current?.incarnationId
    const paneKeys = [...this.collectAgentStatusPaneKeysForPty(ptyId)]
    void this.recheckHookAgentPresenceForPty(ptyId, undefined, paneKeys).then((verdict) => {
      if (this.ptysById.get(ptyId) !== current || current?.incarnationId !== incarnation) {
        return
      }
      const suspended = () =>
        paneKeys.some((paneKey) => this.readPaneAgentIdentity(paneKey)?.suspended === true)
      if (verdict === 'unverifiable' && suspended()) {
        this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.restoreLastAgentExit()
      } else if (verdict === null || verdict === 'unverifiable') {
        this.confirmLegacyPtyAgentExit(ptyId, recoverCompletedHook, verdict === 'unverifiable')
      } else if (verdict === 'exited' && !recoverCompletedHook) {
        this.terminalSideEffects.record(ptyId, { kind: 'agent-exited' })
      } else if (verdict === 'live') {
        this.restoreDisprovedAgentExit(ptyId)
      } else {
        this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.restoreLastAgentExit()
      }
    })
  }

  private restoreDisprovedAgentExit(ptyId: string, confirmedStatus?: 'idle'): void {
    const current = this.ptysById.get(ptyId)
    const restoredStatus = this.ptyTitleTrackersByPtyId
      .get(ptyId)
      ?.tracker.restoreLastAgentExit(confirmedStatus)
    if (!current || restoredStatus === null || restoredStatus === undefined) {
      return
    }
    current.lastAgentStatus = restoredStatus
    if (restoredStatus === 'idle') {
      this.resolvePtyTuiIdleWaiters(current, ptyId)
      // Restored idle from a name-only title still needs settlement evidence before delivery.
      this.deliverPendingMessagesForPty(ptyId)
    }
    for (const leaf of this.getLeavesForPty(ptyId)) {
      // A stale-working clear retains native status rather than neutral status.
      if (leaf.lastAgentStatus === null || current.titleDisplayClear) {
        leaf.lastAgentStatus = restoredStatus
      }
    }
  }

  private confirmLegacyPtyAgentExit(
    ptyId: string,
    recoverCompletedHook: boolean,
    keepOnSilence: boolean
  ): void {
    const pty = this.ptysById.get(ptyId)
    const handle = this.handleByPtyId.get(ptyId)
    if (
      recoverCompletedHook &&
      (!handle || this.getFreshExplicitAgentStatusForPty(handle, ptyId)?.status !== 'idle')
    ) {
      return
    }
    const incarnationId = pty?.incarnationId
    const generation = recoverCompletedHook ? this.ptyGenerations.of(ptyId) : null
    const titleObservedAt = pty?.lastOscTitleAt ?? null
    const foregroundRead = this.ptyForegroundAgent.read(ptyId, titleObservedAt ?? 0)
    if (!pty?.connected || !foregroundRead) {
      if (keepOnSilence) {
        this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.restoreLastAgentExit()
      } else if (!recoverCompletedHook) {
        this.terminalSideEffects.record(ptyId, { kind: 'agent-exited' })
      }
      return
    }
    void foregroundRead.then((result) => {
      const current = this.ptysById.get(ptyId)
      if (
        current !== pty ||
        !current.connected ||
        current.incarnationId !== incarnationId ||
        (recoverCompletedHook && this.ptyGenerations.of(ptyId) !== generation)
      ) {
        return
      }
      if (current.lastOscTitleAt !== titleObservedAt && current.lastAgentStatus !== null) {
        return
      }
      if (
        recoverCompletedHook &&
        (!current.lastAgentStatusObservedLive ||
          // SAFETY: The unchanged recovery-mode entry guard validated this captured const handle.
          this.getFreshExplicitAgentStatusForPty(handle!, ptyId)?.status !== 'idle')
      ) {
        return
      }
      if (recoverCompletedHook && current.lastOscTitleAt !== titleObservedAt) {
        this.confirmPtyAgentExit(ptyId, true)
        return
      }
      if (
        result.controller === this.ptyController &&
        result.available &&
        recognizeAgentProcess(result.process) !== null
      ) {
        // Codex's final native spinner can arrive after its done hook, then clear to the cwd.
        const confirmedStatus =
          recoverCompletedHook && recognizeAgentProcess(result.process)?.agent === 'codex'
            ? 'idle'
            : undefined
        this.restoreDisprovedAgentExit(ptyId, confirmedStatus)
        return
      }
      const answered =
        result.controller === this.ptyController &&
        result.available &&
        typeof result.process === 'string' &&
        result.process.trim().length > 0
      if (!keepOnSilence || answered) {
        if (!recoverCompletedHook) {
          this.terminalSideEffects.record(ptyId, { kind: 'agent-exited' })
        }
      } else {
        this.ptyTitleTrackersByPtyId.get(ptyId)?.tracker.restoreLastAgentExit()
      }
    })
  }

  protected getFreshExplicitAgentStatusForHandle(
    handle: string,
    ptyId: string
  ): ReturnType<typeof selectFreshExplicitAgentStatus> {
    const join = this.ptyHookRows.read(ptyId, handle)
    return join
      ? selectFreshExplicitAgentStatus({
          ...join,
          screenMayHoldDialog: () => this.restoredAgentDialogs.mayStand(ptyId)
        })
      : null
  }

  private readonly agentPromptActivities = new AgentPromptActivities(
    {
      assertHandleTargetsPty: (handle, ptyId) =>
        this.assertLiveTerminalHandleTargetsPty(handle, ptyId),
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getLifecycleGeneration: (ptyId) => this.ptyGenerations.of(ptyId),
      getFreshStatus: (handle, ptyId) => this.getFreshExplicitAgentStatusForPty(handle, ptyId),
      getTitleDisplayClear: (ptyId) => this.terminalTitles.displayClear(ptyId),
      readInputs: (handle, ptyId, waitText) =>
        this.getTerminalWaitPermissionInputs(handle, ptyId, waitText),
      readWaitText: (handle, ptyId) => this.getTerminalAgentStatusSnapshot(handle, ptyId).waitText
    },
    this.agentPromptLifecycles
  )

  protected getAgentPromptActivity(
    handle: string,
    ptyId: string,
    waitTextCache?: AgentPromptWaitTextCache
  ): AgentPromptActivity {
    return this.agentPromptActivities.read(handle, ptyId, waitTextCache)
  }

  protected getFreshExplicitAgentStatusForPty(handle: string, ptyId: string) {
    const explicit = this.getFreshExplicitAgentStatusForHandle(handle, ptyId)
    const floor = this.agentPromptLifecycles.explicitStatusFloor(ptyId)
    return explicit && (floor === undefined || explicit.updatedAt > floor) ? explicit : null
  }

  /** Compare display-projected title and lifecycle together; mixing an echoed stale-working clear with native lifecycle can hide a later dialog. */
  protected getTerminalWaitPermissionInputs(
    handle: string,
    ptyId: string,
    waitTextOverride?: string
  ): TerminalWaitPermissionInputs {
    const clear = this.terminalTitles.displayClear(ptyId)
    const snapshot = this.terminalAgentStatus.getSnapshot(handle, ptyId, clear)
    return {
      terminal:
        waitTextOverride === undefined ? snapshot : { ...snapshot, waitText: waitTextOverride },
      lifecycle: getDisplayPromptLifecycle(this.agentPromptLifecycles.get(ptyId), clear)
    }
  }

  private readonly interactiveWaitEvidence = new InteractiveWaitEvidence(
    {
      getPtyId: (handle) => this.getTerminalAgentStatusPtyId(handle),
      getPaneAgent: (ptyId) => this.getPaneAgentForTuiIdle(ptyId),
      getModel: (ptyId) => this.headlessTerminals.get(ptyId),
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      readWaitScreen: (ptyId) => this.readCurrentTerminalWaitScreen(ptyId),
      readInputs: (handle, ptyId, waitText) =>
        this.getTerminalWaitPermissionInputs(handle, ptyId, waitText),
      getFreshStatus: (handle, ptyId) => this.getFreshExplicitAgentStatusForHandle(handle, ptyId),
      identifyUnowned: (ptyId, needsIdentity) =>
        this.ptyForegroundAgent.identifyUnowned(ptyId, needsIdentity)
    },
    this.terminalScreens
  )

  private readonly interactiveWaits = new TerminalInteractiveWaits({
    getPtyId: (handle) => this.getTerminalAgentStatusPtyId(handle),
    readEvidence: (handle, ptyId) => this.interactiveWaitEvidence.read(handle, ptyId),
    getAgentStatus: (handle) => this.getTerminalAgentStatus(handle)
  })

  getTerminalInteractiveWait(
    handle: string
  ): Promise<RuntimeTerminalInteractiveWait | null | undefined> {
    return this.interactiveWaits.read(handle)
  }

  readOpenCodeStartupPromptOwner(ptyId: string, incarnationId: string, launchToken: string) {
    const pty = this.ptysById.get(ptyId)
    if (!pty || pty.incarnationId !== incarnationId) {
      return null
    }
    // The runtime launch route admits identity immediately after low-level spawn returns.
    if (pty.launchToken === null && pty.launchAgent === null && pty.launchIncarnationId === null) {
      return 'pending' as const
    }
    if (
      pty.launchIncarnationId !== incarnationId ||
      pty.launchToken !== launchToken ||
      (pty.launchAgent !== 'opencode' && pty.launchAgent !== 'opencode2')
    ) {
      return null
    }
    return this.terminalRunFacts.read(ptyId, incarnationId)
  }

  protected getPtyWriteHostPlatform(ptyId: string): NodeJS.Platform {
    return resolvePtyWriteHostPlatform(this.ptysById.get(ptyId))
  }

  protected getPtyAgent(ptyId: string): TerminalAgent | null {
    const pty = this.ptysById.get(ptyId)
    return (
      pty?.launchAgent ??
      pty?.foregroundAgent ??
      (pty && !isShellInFront(pty) ? pty.launchCommandAgent : null) ??
      null
    )
  }
}
