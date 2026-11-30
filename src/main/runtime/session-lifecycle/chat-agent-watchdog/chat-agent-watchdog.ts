import {
  classifyChatAgentExit,
  isChatAgentSuspension,
  isDeliberateChatAgentExit,
  nextChatAgentRestartDelay,
  recentChatAgentRestarts,
  type ChatAgentWatchdogState
} from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type {
  ChatAgentRestartOutcome,
  ChatAgentWatchdogDeps,
  ChatAgentWatchdogPane,
  ChatAgentWatchdogRecord
} from './chat-agent-watchdog-types'

/** A restart that has not shown its agent by then failed, even when its terminal started. */
const RESTART_PROOF_MS = 45_000
/** An OSC 133;D is believed once the shell leads; the prompt's own commands lead it briefly first. */
const FINISH_CONFIRM_DELAY_MS = 400
const LAST_FINISH_MAX_AGE_MS = 30_000

const FORGET_AFTER_MISSED_TICKS = 30

/** One per host: watches every chat pane's agent, records why it left, and resumes it. */
export class ChatAgentWatchdog {
  private readonly records = new Map<string, ChatAgentWatchdogRecord>()
  private readonly restartTimers = new Map<string, () => void>()
  private readonly restartsInFlight = new Set<string>()
  private readonly restartProofDeadline = new Map<string, number>()
  private readonly missedTicks = new Map<string, number>()
  /** The shell's last reported exit code per terminal, for an exit a later read confirms. */
  private readonly lastFinish = new Map<string, { exitCode: number | null; at: number }>()
  private ticking = false

  constructor(
    private readonly deps: ChatAgentWatchdogDeps,
    saved: Iterable<[string, ChatAgentWatchdogRecord]> = []
  ) {
    for (const [paneKey, record] of saved) {
      // A resume that was pending when Orca stopped is rescheduled by the first tick.
      this.records.set(paneKey, record)
    }
  }

  stateOf(paneKey: string): ChatAgentWatchdogState | null {
    return this.records.get(paneKey)?.state ?? null
  }

  /** The chat must not type into this pane: its agent left and is not back yet. */
  isAgentGone(paneKey: string): boolean {
    const phase = this.records.get(paneKey)?.state.phase
    return phase !== undefined && phase !== 'running'
  }

  /** A send just found the shell in front: record the exit now rather than at the next tick. */
  async confirmGone(pane: ChatAgentWatchdogPane): Promise<boolean> {
    if (this.isAgentGone(pane.paneKey)) {
      return true
    }
    const record = this.records.get(pane.paneKey)
    if (record?.seenPtyId !== pane.ptyId) {
      return false
    }
    if ((await this.deps.readForeground(pane.ptyId, pane.agent)) !== 'shell') {
      return false
    }
    await this.recordExit(pane, null)
    return true
  }

  noteCommandFinished(ptyId: string, exitCode: number | null): void {
    const pane = this.deps.listChatPanes().find((candidate) => candidate.ptyId === ptyId)
    if (!pane || this.records.get(pane.paneKey)?.seenPtyId !== ptyId) {
      return
    }
    // Kept for a suspension too: the heartbeat then sees the shell and must not call it an exit.
    this.lastFinish.set(ptyId, { exitCode, at: this.deps.now() })
    if (isChatAgentSuspension(exitCode)) {
      return
    }
    this.deps.schedule(() => {
      void this.deps.readForeground(ptyId, pane.agent).then((foreground) => {
        if (foreground === 'shell' && !this.isAgentGone(pane.paneKey)) {
          return this.recordExit(pane, exitCode)
        }
        return undefined
      })
    }, FINISH_CONFIRM_DELAY_MS)
  }

  /** The heartbeat: one fresh foreground read per chat pane. */
  async tick(): Promise<void> {
    if (this.ticking) {
      return
    }
    this.ticking = true
    try {
      const panes = this.deps.listChatPanes()
      await Promise.all(panes.map((pane) => this.checkPane(pane).catch(() => undefined)))
      this.forgetClosedPanes(new Set(panes.map((pane) => pane.paneKey)))
    } finally {
      this.ticking = false
    }
  }

  /** The user picked Resume / Start fresh / Close, or switched auto-restart off: stop retrying. */
  cancelRestart(paneKey: string): void {
    this.restartTimers.get(paneKey)?.()
    this.restartTimers.delete(paneKey)
    const record = this.records.get(paneKey)
    if (record?.state.phase === 'restarting' && !this.restartsInFlight.has(paneKey)) {
      this.update(paneKey, { ...record, state: { ...record.state, phase: 'gave-up' } })
    }
  }

  dispose(): void {
    for (const cancel of this.restartTimers.values()) {
      cancel()
    }
    this.restartTimers.clear()
  }

  private async checkPane(pane: ChatAgentWatchdogPane): Promise<void> {
    if (this.restartsInFlight.has(pane.paneKey)) {
      return
    }
    const foreground = await this.deps.readForeground(pane.ptyId, pane.agent)
    const record = this.records.get(pane.paneKey)
    if (foreground === 'agent') {
      this.noteRunning(pane, record)
      return
    }
    if (!record) {
      return
    }
    const { phase } = record.state
    if (phase === 'running') {
      if (foreground === 'shell' && record.seenPtyId === pane.ptyId) {
        await this.recordExit(pane, null)
      }
      return
    }
    if (phase === 'restarting') {
      const deadline = this.restartProofDeadline.get(pane.paneKey)
      if (deadline !== undefined && this.deps.now() >= deadline) {
        this.restartProofDeadline.delete(pane.paneKey)
        this.afterFailedRestart(pane.paneKey, 'did_not_start')
      } else if (deadline === undefined && !this.restartTimers.has(pane.paneKey)) {
        // Orca stopped with a resume pending.
        this.scheduleRestart(pane.paneKey)
      }
    }
  }

  private noteRunning(
    pane: ChatAgentWatchdogPane,
    record: ChatAgentWatchdogRecord | undefined
  ): void {
    this.restartProofDeadline.delete(pane.paneKey)
    this.lastFinish.delete(pane.ptyId)
    const now = this.deps.now()
    const next: ChatAgentWatchdogRecord = {
      seenPtyId: pane.ptyId,
      launchConfig: pane.launchConfig ?? record?.launchConfig,
      state: {
        phase: 'running',
        agent: pane.agent,
        sessionId: pane.sessionId ?? record?.state.sessionId ?? null,
        attempts: recentChatAgentRestarts(record?.state.attempts ?? [], now)
      }
    }
    if (
      record &&
      record.state.phase === 'running' &&
      record.seenPtyId === next.seenPtyId &&
      record.state.sessionId === next.state.sessionId &&
      record.launchConfig === next.launchConfig
    ) {
      return
    }
    this.cancelTimer(pane.paneKey)
    this.update(pane.paneKey, next)
  }

  private async recordExit(pane: ChatAgentWatchdogPane, reported: number | null): Promise<void> {
    const record = this.records.get(pane.paneKey)
    if (!record || record.state.phase !== 'running') {
      return
    }
    const at = this.deps.now()
    const finish = this.lastFinish.get(pane.ptyId)
    // A stopped (Ctrl+Z) agent still holds its session until `fg`: nothing to do.
    if (isChatAgentSuspension(finish?.exitCode ?? null) || isChatAgentSuspension(reported)) {
      return
    }
    this.lastFinish.delete(pane.ptyId)
    const exitCode =
      reported === null && finish && at - finish.at < LAST_FINISH_MAX_AGE_MS
        ? finish.exitCode
        : reported
    const cause = classifyChatAgentExit(exitCode)
    // Claimed before the slow kernel-log read, so a second report of the same exit stops here.
    const exited: ChatAgentWatchdogRecord = {
      ...record,
      state: { ...record.state, phase: 'exited', exit: { at, exitCode, cause, oom: false } }
    }
    this.update(pane.paneKey, exited)
    const oom =
      cause === 'killed' || cause === 'gone' ? await this.deps.readOomKill(at - 60_000) : false
    const current = this.records.get(pane.paneKey)
    if (current?.state.exit?.at !== at) {
      return
    }
    const withOom = oom
      ? { ...current, state: { ...current.state, exit: { at, exitCode, cause, oom } } }
      : current
    if (isDeliberateChatAgentExit(cause) || !this.deps.autoRestartEnabled()) {
      this.update(pane.paneKey, withOom)
      return
    }
    this.records.set(pane.paneKey, withOom)
    this.scheduleRestart(pane.paneKey)
  }

  private scheduleRestart(paneKey: string): void {
    const record = this.records.get(paneKey)
    if (!record) {
      return
    }
    const now = this.deps.now()
    const delay = nextChatAgentRestartDelay(record.state.attempts, now)
    if (delay === null) {
      this.update(paneKey, { ...record, state: { ...record.state, phase: 'gave-up' } })
      return
    }
    this.cancelTimer(paneKey)
    this.restartTimers.set(
      paneKey,
      this.deps.schedule(() => {
        this.restartTimers.delete(paneKey)
        void this.runRestart(paneKey)
      }, delay)
    )
    this.update(paneKey, {
      ...record,
      state: { ...record.state, phase: 'restarting', nextAttemptAt: now + delay }
    })
  }

  private async runRestart(paneKey: string): Promise<void> {
    const record = this.records.get(paneKey)
    const pane = this.deps.listChatPanes().find((candidate) => candidate.paneKey === paneKey)
    if (
      !record ||
      record.state.phase !== 'restarting' ||
      !pane ||
      this.restartsInFlight.has(paneKey)
    ) {
      return
    }
    if (!this.deps.autoRestartEnabled()) {
      this.update(paneKey, { ...record, state: { ...record.state, phase: 'gave-up' } })
      return
    }
    // Someone resumed it by hand meanwhile: never two agents on one session.
    if ((await this.deps.readForeground(pane.ptyId, pane.agent)) === 'agent') {
      this.noteRunning(pane, record)
      return
    }
    const now = this.deps.now()
    const attempts = [...recentChatAgentRestarts(record.state.attempts, now), now]
    const started: ChatAgentWatchdogRecord = {
      ...record,
      state: { ...record.state, attempts, nextAttemptAt: undefined }
    }
    this.update(paneKey, started)
    this.restartsInFlight.add(paneKey)
    let outcome: ChatAgentRestartOutcome
    try {
      outcome = await this.deps.restart(pane, started)
    } catch {
      outcome = { ok: false, reason: 'failed' }
    } finally {
      this.restartsInFlight.delete(paneKey)
    }
    if (outcome.ok) {
      this.restartProofDeadline.set(paneKey, this.deps.now() + RESTART_PROOF_MS)
      return
    }
    this.afterFailedRestart(paneKey, outcome.reason)
  }

  private afterFailedRestart(paneKey: string, reason: string): void {
    const record = this.records.get(paneKey)
    if (!record) {
      return
    }
    const failed = { ...record, state: { ...record.state, lastFailure: reason } }
    // Without a session to resume, a retry would start a fresh agent: the user decides that.
    if (reason === 'no_resume' || reason === 'held_elsewhere') {
      this.update(paneKey, { ...failed, state: { ...failed.state, phase: 'gave-up' } })
      return
    }
    this.records.set(paneKey, failed)
    this.scheduleRestart(paneKey)
  }

  /** A pane missing for a while was closed; a short gap is a terminal still reattaching after a restart. */
  private forgetClosedPanes(open: ReadonlySet<string>): void {
    let changed = false
    for (const paneKey of this.records.keys()) {
      if (open.has(paneKey) || this.restartsInFlight.has(paneKey)) {
        this.missedTicks.delete(paneKey)
        continue
      }
      const missed = (this.missedTicks.get(paneKey) ?? 0) + 1
      this.missedTicks.set(paneKey, missed)
      if (missed >= FORGET_AFTER_MISSED_TICKS) {
        this.missedTicks.delete(paneKey)
        this.cancelTimer(paneKey)
        this.records.delete(paneKey)
        changed = true
      }
    }
    if (changed) {
      this.deps.save(this.records)
    }
  }

  private cancelTimer(paneKey: string): void {
    this.restartTimers.get(paneKey)?.()
    this.restartTimers.delete(paneKey)
  }

  private update(paneKey: string, record: ChatAgentWatchdogRecord): void {
    this.records.set(paneKey, record)
    this.deps.save(this.records)
    this.deps.publish(paneKey, record.state)
  }
}
