import {
  classifyChatAgentExit,
  isChatAgentSuspension,
  isPlannedChatAgentExit,
  isDeliberateChatAgentFinish,
  nextChatAgentRestartDelay,
  recentChatAgentRestarts
} from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type {
  ChatAgentRestartOutcome,
  ChatAgentWatchdogDeps,
  ChatAgentWatchdogPane,
  ChatAgentWatchdogRecord
} from './chat-agent-watchdog-types'
import { ClosedChatPaneSweep } from './closed-chat-pane-sweep'
import { ChatAgentShellFinishes } from './chat-agent-shell-finishes'
import { ChatAgentPaneGenerations } from './chat-agent-pane-generations'
import { ReplacedChatTerminalShells } from './replaced-chat-terminal-shells'
import { ChatAgentRestartTimers } from './chat-agent-restart-timers'
import { nextRunningChatAgentRecord, withChatAgentState } from './chat-agent-running-record'

/** A restart that has not shown its agent by then failed, even when its terminal started. */
const RESTART_PROOF_MS = 45_000
/** An OSC 133;D is believed once the shell leads; the prompt's own commands lead it briefly first. */
const FINISH_CONFIRM_DELAY_MS = 400

/** One per host: watches every chat pane's agent, records why it left, and resumes it. */
export class ChatAgentWatchdog {
  private readonly records = new Map<string, ChatAgentWatchdogRecord>()
  private readonly restartTimers = new ChatAgentRestartTimers((run, delayMs) =>
    this.deps.schedule(run, delayMs)
  )
  private readonly restartsInFlight = new Set<string>()
  private readonly restartProofDeadline = new Map<string, number>()
  private readonly closedPanes = new ClosedChatPaneSweep()
  private readonly replacedShells = new ReplacedChatTerminalShells()
  /** The shell's last reported exit code per terminal, for an exit a later read confirms. */
  readonly finishes = new ChatAgentShellFinishes()
  private ticking = false

  private readonly generations = new ChatAgentPaneGenerations((pane) => this.readForeground(pane))

  constructor(private readonly deps: ChatAgentWatchdogDeps) {}

  /** What the last Orca run saved; a pane already seen in this run keeps its newer record. A resume that was pending
   *  when Orca stopped is rescheduled by the next tick. */
  restore(saved: Iterable<[string, ChatAgentWatchdogRecord]>): void {
    for (const [paneKey, record] of saved) {
      if (!this.records.has(paneKey)) {
        this.records.set(paneKey, record)
        this.closedPanes.noteRestored(paneKey)
      }
    }
  }

  /** Nothing to watch: no chat pane and no record of one. */
  isIdle(): boolean {
    return this.records.size === 0 && this.deps.listChatPanes().length === 0
  }

  /** The verdict, with the saved session and launch recipe, which outlive the terminal and Orca itself. */
  recordOf(paneKey: string): ChatAgentWatchdogRecord | null {
    return this.records.get(paneKey) ?? null
  }

  /** The chat must not type into this pane: its agent left and is not back yet. */
  isAgentGone(paneKey: string): boolean {
    const phase = this.records.get(paneKey)?.state.phase
    return phase !== undefined && phase !== 'running'
  }

  /** A send's fresh read: an agent in front is back (resumed by hand), a shell in front is never typed into, with or
   *  without a record; only an unknown or outdated read leaves the record's verdict. */
  async confirmGone(pane: ChatAgentWatchdogPane): Promise<boolean> {
    const { foreground, isCurrent } = await this.generations.read(pane)
    if (!isCurrent()) {
      return this.isAgentGone(pane.paneKey)
    }
    // Also while a restart is in flight: the agent seen is the user's own or the restart's, and either settles it.
    if (foreground === 'agent') {
      this.noteRunning(pane, this.records.get(pane.paneKey))
      return false
    }
    if (foreground === 'shell') {
      if (this.records.get(pane.paneKey)?.seenPtyId === pane.ptyId) {
        await this.recordExit(pane, null)
      }
      return true
    }
    return this.isAgentGone(pane.paneKey)
  }

  /** Any program in front passes for a running agent, but only the agent itself clears a recorded exit: an editor
   *  opened after it left must not receive the chat's text. A restart Orca launched is proven by its own read. */
  private async readForeground(
    pane: ChatAgentWatchdogPane
  ): Promise<'agent' | 'shell' | 'unknown'> {
    const foreground = await this.deps.readForeground(pane.ptyId, pane.agent)
    if (
      foreground !== 'agent' ||
      !this.deps.readExactForeground ||
      !this.isAgentGone(pane.paneKey) ||
      this.restartProofDeadline.has(pane.paneKey)
    ) {
      return foreground
    }
    return (await this.deps.readExactForeground(pane.ptyId, pane.agent)) === 'agent'
      ? 'agent'
      : 'unknown'
  }

  noteCommandFinished(ptyId: string, exitCode: number | null): void {
    const pane = this.deps.listChatPanes().find((candidate) => candidate.ptyId === ptyId)
    let record = pane ? this.records.get(pane.paneKey) : undefined
    // A relaunched agent the user ends or stops before a heartbeat saw it still ran: its finish is recorded, not
    // retried as a launch that never started.
    if (
      pane &&
      record?.state.phase === 'restarting' &&
      this.restartProofDeadline.has(pane.paneKey) &&
      isDeliberateChatAgentFinish(exitCode)
    ) {
      this.noteRunning(pane, record)
      record = this.records.get(pane.paneKey)
    }
    // Only a running agent's finish counts: a restart in flight owns the pane until it settles.
    if (!pane || record?.seenPtyId !== ptyId || record.state.phase !== 'running') {
      return
    }
    // A command run in the shell before the agent's exit is confirmed must not replace the agent's code.
    if (this.finishes.isConfirming(ptyId)) {
      return
    }
    this.generations.bump(pane.paneKey)
    const at = this.deps.now()
    // Kept for a suspension too: the heartbeat then sees the shell and must not call it an exit.
    this.finishes.note(ptyId, exitCode, at)
    if (isChatAgentSuspension(exitCode)) {
      return
    }
    // Checked from now: a later finish or running agent (a successor in this terminal) outdates this one's code.
    const isCurrent = this.generations.check(pane.paneKey)
    this.deps.schedule(() => {
      // recordExit takes only a running agent's exit.
      void this.generations
        .read(pane, isCurrent)
        .then(({ foreground }) =>
          foreground === 'shell' && isCurrent() ? this.recordExit(pane, exitCode) : undefined
        )
        .finally(() => this.finishes.settle(ptyId, at))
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

  /** The user picked Stop retrying, Resume / Start fresh / Close, or switched auto-restart off: stop retrying, including
   *  an attempt already running, which checks the bumped generation before its stop and launch. */
  cancelRestart(paneKey: string | null | undefined): void {
    if (!paneKey) {
      return
    }
    this.restartTimers.cancel(paneKey)
    this.generations.bump(paneKey)
    const record = this.records.get(paneKey)
    if (record?.state.phase === 'restarting') {
      this.update(paneKey, withChatAgentState(record, { phase: 'gave-up' }))
    }
  }

  private async checkPane(pane: ChatAgentWatchdogPane): Promise<void> {
    const { foreground, isCurrent } = await this.generations.read(pane)
    const record = this.records.get(pane.paneKey)
    if (foreground === 'agent' && isCurrent()) {
      this.noteRunning(pane, record)
      return
    }
    // An outdated read decides nothing; a restart in flight settles its own attempt.
    if (!isCurrent() || !record || this.restartsInFlight.has(pane.paneKey)) {
      return
    }
    if (record.state.phase === 'running') {
      // A replaced terminal (Orca restarted, its agent killed with the old one) is believed after a while; longer
      // when it holds a launch of its own (an account switch or restore still starting its agent).
      if (
        foreground === 'shell' &&
        (record.seenPtyId === pane.ptyId || this.replacedShells.settled(pane, this.deps.now()))
      ) {
        await this.recordExit(pane, null)
      }
      return
    }
    if (record.state.phase === 'restarting') {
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
    this.finishes.forget(pane.ptyId)
    // Also when the record is unchanged (same terminal and session): a finish still awaiting its read was a predecessor's.
    this.generations.bump(pane.paneKey)
    const next = nextRunningChatAgentRecord(pane, record, this.deps.now())
    if (next) {
      this.restartTimers.cancel(pane.paneKey)
      this.update(pane.paneKey, next)
    }
  }

  private async recordExit(pane: ChatAgentWatchdogPane, reported: number | null): Promise<void> {
    const record = this.records.get(pane.paneKey)
    if (!record || record.state.phase !== 'running') {
      return
    }
    const at = this.deps.now()
    const exitCode = this.finishes.take(pane.ptyId, reported, at)
    // A stopped (Ctrl+Z) agent still holds its session until `fg`: nothing to do.
    if (exitCode === 'suspended') {
      return
    }
    const cause = classifyChatAgentExit(exitCode)
    // Claimed before the slow kernel-log read, so a second report of the same exit stops here.
    const exited = withChatAgentState(record, {
      phase: 'exited',
      exit: { at, exitCode, cause, oom: false }
    })
    this.generations.bump(pane.paneKey)
    this.update(pane.paneKey, exited)
    const isCurrent = this.generations.check(pane.paneKey)
    const oom =
      cause === 'killed' || cause === 'gone' ? await this.deps.readOomKill(at - 60_000) : false
    const current = this.records.get(pane.paneKey)
    if (!current || current.state.exit?.at !== at) {
      return
    }
    const withOom = withChatAgentState(current, { exit: { at, exitCode, cause, oom } })
    const planned = isPlannedChatAgentExit(cause, oom, record.seenPtyId === pane.ptyId)
    if (planned || !this.deps.autoRestartEnabled() || !isCurrent()) {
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
      this.update(paneKey, withChatAgentState(record, { phase: 'gave-up' }))
      return
    }
    this.restartTimers.set(paneKey, () => void this.runRestart(paneKey), delay)
    this.update(
      paneKey,
      withChatAgentState(record, { phase: 'restarting', nextAttemptAt: now + delay })
    )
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
      this.update(paneKey, withChatAgentState(record, { phase: 'gave-up' }))
      return
    }
    // In flight from its first read, so no heartbeat schedules a second attempt meanwhile.
    this.restartsInFlight.add(paneKey)
    await this.attemptRestart(pane, paneKey).finally(() => this.restartsInFlight.delete(paneKey))
  }

  private async attemptRestart(pane: ChatAgentWatchdogPane, paneKey: string): Promise<void> {
    // Someone resumed it by hand meanwhile: never two agents on one session.
    const { foreground, isCurrent } = await this.generations.read(pane)
    const current = this.records.get(paneKey)
    if (!isCurrent() || current?.state.phase !== 'restarting') {
      return
    }
    if (foreground === 'agent') {
      this.noteRunning(pane, current)
      return
    }
    // Another program (an editor) or an unreadable foreground: the window's restart would stop it. The next tick retries.
    if (foreground !== 'shell') {
      return
    }
    // The user may turn automatic restart off while the read is in flight.
    if (!this.deps.autoRestartEnabled()) {
      this.update(paneKey, withChatAgentState(current, { phase: 'gave-up' }))
      return
    }
    const now = this.deps.now()
    const attempts = [...recentChatAgentRestarts(current.state.attempts, now), now]
    const started = withChatAgentState(current, { attempts, nextAttemptAt: undefined })
    this.update(paneKey, started)
    // Read again last before the stop: an agent the user started in this terminal meanwhile is recorded as running.
    const confirmShell = this.generations.confirmShell(pane, isCurrent, () =>
      this.noteRunning(pane, this.records.get(paneKey))
    )
    const stillCurrent = async (): Promise<boolean> =>
      (await confirmShell()) && this.deps.autoRestartEnabled()
    const outcome: ChatAgentRestartOutcome = await this.deps
      .restart(pane, started, { isCurrent, stillCurrent })
      .catch(() => ({ ok: false, reason: 'failed' }))
    if (!isCurrent()) {
      return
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
    const failed = withChatAgentState(record, { lastFailure: reason })
    // Without a session to resume, a retry would start a fresh agent: the user decides that.
    if (reason === 'no_resume' || reason === 'held_elsewhere') {
      this.update(paneKey, withChatAgentState(failed, { phase: 'gave-up' }))
      return
    }
    this.records.set(paneKey, failed)
    this.scheduleRestart(paneKey)
  }

  private forgetClosedPanes(open: ReadonlySet<string>): void {
    const closed = this.closedPanes.sweep(
      this.records.keys(),
      (paneKey) => open.has(paneKey) || this.restartsInFlight.has(paneKey),
      this.deps.censusComplete?.() ?? true
    )
    for (const paneKey of closed) {
      this.replacedShells.forget(paneKey)
      this.restartTimers.cancel(paneKey)
      this.generations.forget(paneKey)
      this.records.delete(paneKey)
    }
    if (closed.length > 0) {
      this.deps.save(this.records)
    }
  }

  private update(paneKey: string, record: ChatAgentWatchdogRecord): void {
    this.records.set(paneKey, record)
    this.deps.save(this.records)
    this.deps.publish(paneKey, record.state)
  }
}
