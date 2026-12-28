import { recognizeAgentProcess } from '#shared/agent-status/process/agent-process-recognition'
import type { PaneAgents } from '../../../agent-session/status/pane-agents-contract'
import type { AgentWorkersDeps } from '../agent-workers-contract'

type HookPresence = 'live' | 'unverifiable' | 'exited' | null

type ForegroundRead = Awaited<NonNullable<ReturnType<PaneAgents['ptyForegroundAgent']['read']>>>

/** Decides whether an agent whose title went away really ended: the hook server is asked first, then
 *  the terminal's foreground process. */
export class AgentExitConfirmation {
  constructor(private readonly deps: AgentWorkersDeps) {}

  /** What the hook server says of the PTY's agent; null when it knows none. */
  async readHookPresence(
    ptyId: string,
    exitedSince?: number,
    paneKeys: Iterable<string> = this.deps.records.collectAgentStatusPaneKeysForPty(ptyId)
  ): Promise<HookPresence> {
    const { inputs } = this.deps.host
    if (!inputs.checkHookAgentPresence) {
      return null
    }
    const verdicts = await Promise.all(
      Array.from(paneKeys, (paneKey) =>
        // SAFETY: Keep the original TypeError if collecting pane keys invalidates this callback.
        exitedSince === undefined
          ? inputs.checkHookAgentPresence!(paneKey)
          : inputs.checkHookAgentPresence!(paneKey, exitedSince)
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

  /** `recoverCompletedHook` only looks for a status to give back; it never announces an exit. */
  confirm(ptyId: string, recoverCompletedHook = false): void {
    const { records, agents } = this.deps
    const pty = records.ptysById.get(ptyId)
    const incarnation = pty?.incarnationId
    const paneKeys = [...records.collectAgentStatusPaneKeysForPty(ptyId)]
    const isSuspended = () =>
      paneKeys.some((paneKey) => agents.readPaneAgentIdentity(paneKey)?.suspended === true)
    void this.readHookPresence(ptyId, undefined, paneKeys).then((presence) => {
      if (records.ptysById.get(ptyId) !== pty || pty?.incarnationId !== incarnation) {
        return
      }
      if (presence === 'unverifiable' && isSuspended()) {
        this.restoreTitleStatus(ptyId)
      } else if (presence === null || presence === 'unverifiable') {
        this.confirmByForeground(ptyId, recoverCompletedHook, presence === 'unverifiable')
      } else if (presence === 'exited' && !recoverCompletedHook) {
        this.announceExit(ptyId)
      } else if (presence === 'live') {
        this.restoreStatus(ptyId)
      } else {
        this.restoreTitleStatus(ptyId)
      }
    })
  }

  private confirmByForeground(
    ptyId: string,
    recoverCompletedHook: boolean,
    keepOnSilence: boolean
  ): void {
    const { records, agents } = this.deps
    const pty = records.ptysById.get(ptyId)
    const handle = records.handleByPtyId.get(ptyId)
    if (recoverCompletedHook && !this.isReportedIdle(handle, ptyId)) {
      return
    }
    const incarnationId = pty?.incarnationId
    const generation = recoverCompletedHook ? records.ptyGenerations.of(ptyId) : null
    const titleObservedAt = pty?.lastOscTitleAt ?? null
    const foregroundRead = agents.ptyForegroundAgent.read(ptyId, titleObservedAt ?? 0)
    if (!pty?.connected || !foregroundRead) {
      if (keepOnSilence) {
        this.restoreTitleStatus(ptyId)
      } else if (!recoverCompletedHook) {
        this.announceExit(ptyId)
      }
      return
    }
    void foregroundRead.then((read) => {
      if (
        records.ptysById.get(ptyId) !== pty ||
        !pty.connected ||
        pty.incarnationId !== incarnationId ||
        (recoverCompletedHook && records.ptyGenerations.of(ptyId) !== generation)
      ) {
        return
      }
      const titleChanged = pty.lastOscTitleAt !== titleObservedAt
      if (titleChanged && pty.lastAgentStatus !== null) {
        return
      }
      if (
        recoverCompletedHook &&
        (!pty.lastAgentStatusObservedLive || !this.isReportedIdle(handle, ptyId))
      ) {
        return
      }
      if (recoverCompletedHook && titleChanged) {
        this.confirm(ptyId, true)
        return
      }
      this.applyForeground(ptyId, read, recoverCompletedHook, keepOnSilence)
    })
  }

  private applyForeground(
    ptyId: string,
    read: ForegroundRead,
    recoverCompletedHook: boolean,
    keepOnSilence: boolean
  ): void {
    const process =
      read.controller === this.deps.ptyHost.ptyController && read.available ? read.process : null
    const recognized = recognizeAgentProcess(process)
    if (recognized !== null) {
      // Codex's final native spinner can arrive after its done hook, then clear to the cwd.
      const isFinishedCodex = recoverCompletedHook && recognized.agent === 'codex'
      this.restoreStatus(ptyId, isFinishedCodex ? 'idle' : undefined)
      return
    }
    if (keepOnSilence && typeof process !== 'string') {
      this.restoreTitleStatus(ptyId)
    } else if (!recoverCompletedHook) {
      this.announceExit(ptyId)
    }
  }

  private isReportedIdle(handle: string | undefined, ptyId: string): boolean {
    return (
      !!handle &&
      this.deps.agents.getFreshExplicitAgentStatusForPty(handle, ptyId)?.status === 'idle'
    )
  }

  private announceExit(ptyId: string): void {
    this.deps.output.terminalSideEffects.record(ptyId, { kind: 'agent-exited' })
  }

  private restoreTitleStatus(ptyId: string, confirmedStatus?: 'idle') {
    return this.deps.output.titleTrackers.get(ptyId)?.tracker.restoreLastAgentExit(confirmedStatus)
  }

  /** The agent still runs: the PTY and its panes get back the status its title had dropped. */
  private restoreStatus(ptyId: string, confirmedStatus?: 'idle'): void {
    const { records, input, mail } = this.deps
    const pty = records.ptysById.get(ptyId)
    const restored = this.restoreTitleStatus(ptyId, confirmedStatus)
    if (!pty || restored === null || restored === undefined) {
      return
    }
    pty.lastAgentStatus = restored
    if (restored === 'idle') {
      input.resolvePtyTuiIdleWaiters(pty, ptyId)
      // Restored idle from a name-only title still needs settlement evidence before delivery.
      mail.deliverPendingMessagesForPty(ptyId)
    }
    for (const leaf of records.getLeavesForPty(ptyId)) {
      // A stale-working clear retains native status rather than neutral status.
      if (leaf.lastAgentStatus === null || pty.titleDisplayClear) {
        leaf.lastAgentStatus = restored
      }
    }
  }
}
