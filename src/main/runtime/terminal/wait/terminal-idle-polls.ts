import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import type {
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  buildPtyTerminalWaitBlockedResult,
  buildPtyTerminalWaitResult
} from './terminal-wait-results'
import type { QuietForegroundLane, TuiIdleVerdict } from './tui-idle-evidence'
import { outputClockOf } from './tui-idle-evidence-source'
import { PaneMoment, type PaneMomentSource, type PaneMomentVerdict } from './tui-idle-pane-moment'

import { IdlePaneSweep } from './idle-pane-sweep'
import { isQuietForQuiescence } from './quiet-foreground-quiescence'
import { ReattachedRestTitleReads } from './reattached-rest-title'
import { readGjcLaunchScreen } from './gjc-launch-screen'

import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GjcLaunchReadiness, TerminalWaiter } from './terminal-waiter'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** A foreground read that proved nothing is retried after this, while the pane stays quiet. */
const FAILED_FOREGROUND_RETRY_MS = 10_000

type RuntimeTerminalIdlePollDependencies = PaneMomentSource & {
  intervalMs: number
  getOutputSequence(ptyId: string): number
  stillNamesPty(handle: string, pty: RuntimePtyWorktreeRecord): boolean
  reject(waiter: TerminalWaiter, code: 'terminal_handle_stale' | 'timeout'): void
  /** Whether the pane's running command has painted anything of its own. */
  hasCommandPainted(ptyId: string): boolean
  /** Whether the pane is a fresh explicit-command launch whose command has not painted yet. */
  awaitsLaunchPaint(ptyId: string): boolean
  resolve(waiter: TerminalWaiter, result: RuntimeTerminalWait): void
  /** Asks a reattached pane's program to repaint, once per reattach and only before it painted. */
  requestReattachedRepaint?(ptyId: string): void
  /** True once a fresh read put the rest title's own agent in front and its idle was admitted. */
  confirmRestTitle?(ptyId: string, agent: TuiAgent): Promise<boolean>
}

type IdlePollEntry = {
  waiter: TerminalWaiter
  pty: RuntimePtyWorktreeRecord
  foregroundPollInFlight: boolean
  screenReadInFlight: boolean
}

/** One reading of a waiter's pane, and the results it would settle with. */
type IdlePollSample = PaneMomentVerdict & {
  ptyId: string
  ready(): RuntimeTerminalWait
  blocked(reason: RuntimeTerminalWaitBlockedReason): RuntimeTerminalWait
  isQuiet(lane: QuietForegroundLane): boolean
}

/** A foreground read pinned to the quiet stretch it was taken in; output moving on retires it. */
type QuietForegroundRead = {
  pty: RuntimePtyWorktreeRecord
  /** Absent while the shared read is pending, null when it failed. */
  process?: string | null
  outputClockAt: number | null
  sequence: number
  /** When the read began; a failed (null) read is retried only after the retry interval. */
  readAt: number
}

export class RuntimeTerminalIdlePolls {
  private readonly entries = new Set<IdlePollEntry>()
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private readonly quietForegroundByPtyId = new Map<string, QuietForegroundRead>()
  /** Pending waits per pane: pane-shared read state lives until the last of them ends. */
  private readonly entriesByPtyId = new Map<string, Set<IdlePollEntry>>()
  private readonly paneSweep = new IdlePaneSweep(this.entriesByPtyId, (ptyId) =>
    this.tickPane(ptyId)
  )
  private readonly recheckTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly restTitleReads: ReattachedRestTitleReads<RuntimePtyWorktreeRecord>
  /** The evidence source the polls evaluate with: the shared one plus this poll's own foreground reads. */
  private readonly evidenceSource: PaneMomentSource

  constructor(private readonly deps: RuntimeTerminalIdlePollDependencies) {
    this.evidenceSource = {
      ...deps,
      getQuietForegroundProcess: (ptyId) => this.quietForegroundRead(ptyId)?.process ?? null
    }
    this.restTitleReads = new ReattachedRestTitleReads(
      (pty) => outputClockOf(deps, pty),
      deps.confirmRestTitle
    )
  }

  private quietForegroundRead(ptyId: string | null | undefined): QuietForegroundRead | undefined {
    const read = ptyId ? this.quietForegroundByPtyId.get(ptyId) : undefined
    return read &&
      this.deps.getOutputSequence(read.pty.ptyId) === read.sequence &&
      outputClockOf(this.deps, read.pty) === read.outputClockAt
      ? read
      : undefined
  }

  /** `verdict` is what the caller just evaluated; weak ready is checked at once, not a sweep later. */
  start(waiter: TerminalWaiter, pty: RuntimePtyWorktreeRecord, verdict?: TuiIdleVerdict): void {
    const entry = { waiter, pty, foregroundPollInFlight: false, screenReadInFlight: false }
    this.entries.add(entry)
    const paneEntries = this.entriesByPtyId.get(pty.ptyId) ?? new Set<IdlePollEntry>()
    paneEntries.add(entry)
    this.entriesByPtyId.set(pty.ptyId, paneEntries)
    entry.waiter.cancelIdlePoll = () => this.stop(entry)
    // Share one sweep timer so idle main wakeups do not scale with waiter count.
    if (!this.sweepTimer) {
      this.sweepTimer = setInterval(() => void this.paneSweep.run(), this.deps.intervalMs)
    }
    // Why now, not at the sweep: a reattached pane counts only once it repaints, and a short wait
    // can expire before the first sweep asks (#62190).
    this.deps.requestReattachedRepaint?.(pty.ptyId)
    // Probe weak ready immediately; short automation waits may expire before the next sweep.
    if (verdict?.kind === 'ready-weak') {
      void this.tick(entry)
    } else if (verdict) {
      this.armRecheck(entry, verdict)
    }
  }

  /** Test/diagnostic seam: live sweep handles, which must stay at most one. */
  get activeTimerCount(): number {
    return this.sweepTimer ? 1 : 0
  }

  private armRecheck({ pty: { ptyId } }: IdlePollEntry, verdict: TuiIdleVerdict): void {
    const recheckAt = verdict.kind === 'pending' ? verdict.recheckAt : undefined
    if (recheckAt === undefined || this.recheckTimers.has(ptyId)) {
      return
    }
    const recheck = (): void => {
      this.recheckTimers.delete(ptyId)
      this.tickPane(ptyId)
    }
    this.recheckTimers.set(ptyId, setTimeout(recheck, Math.max(recheckAt - Date.now(), 0)))
  }

  private tickPane(ptyId: string): void {
    let moment: PaneMoment | undefined
    // Snapshot and run independently without awaiting: slow process reads cannot delay peers, and newly registered waits start next tick.
    for (const entry of Array.from(this.entriesByPtyId.get(ptyId) ?? [])) {
      moment = moment?.pty === entry.pty ? moment : this.look(entry)
      void this.tick(entry, moment)
    }
  }

  private look(entry: IdlePollEntry): PaneMoment {
    return new PaneMoment(this.evidenceSource, entry.pty)
  }

  private sample(entry: IdlePollEntry, moment: PaneMoment): IdlePollSample {
    const { handle } = entry.waiter
    // PTY records mutate in place, so this captured reference remains live.
    const { pty } = entry
    return {
      ...moment.verdictFor(entry.waiter),
      ptyId: pty.ptyId,
      ready: () => buildPtyTerminalWaitResult(handle, 'tui-idle', pty),
      blocked: (reason) => buildPtyTerminalWaitBlockedResult(handle, 'tui-idle', pty, reason),
      isQuiet: (lane) =>
        isQuietForQuiescence(outputClockOf(this.deps, pty), lane, pty.ptyId, this.deps)
    }
  }

  // Settle direct evidence first. Only a pending or weak idle sample needs a provider read.
  private pendingSample(
    entry: IdlePollEntry,
    moment: PaneMoment,
    sequence?: number
  ): IdlePollSample | null {
    if (
      !this.entries.has(entry) ||
      (sequence !== undefined && sequence !== this.deps.getOutputSequence(entry.pty.ptyId))
    ) {
      return null
    }
    const sample = this.sample(entry, moment)
    const { verdict, ptyId } = sample
    if (verdict.kind === 'blocked') {
      this.settle(entry, sample.blocked(verdict.reason))
      return null
    }
    // Strong readiness outranks unscoped dialog wording elsewhere on the screen.
    if (verdict.kind === 'ready-strong' || sample.takesInputNow) {
      this.settle(entry, sample.ready())
      return null
    }
    this.armRecheck(entry, verdict)
    // A reattached pane counts only once its program repaints it, even while working.
    if (sequence === undefined && ptyId) {
      this.deps.requestReattachedRepaint?.(ptyId)
    }
    return verdict.kind === 'working' ? null : sample
  }

  private async tick(entry: IdlePollEntry, moment = this.look(entry)): Promise<void> {
    let startedForegroundPoll = false
    try {
      if (entry.waiter.gjcLaunch) {
        this.tickGjcLaunch(entry, entry.waiter.gjcLaunch)
        return
      }
      let sample = this.pendingSample(entry, moment)
      if (!sample || entry.screenReadInFlight) {
        return
      }
      const { ptyId } = sample
      // Reads can outlive the output they inspected. Agent status can also change without output.
      const sequence = this.deps.getOutputSequence(ptyId)
      const screenRead = moment.readScreen()
      if (screenRead) {
        entry.screenReadInFlight = true
        const read = await screenRead.finally(() => {
          entry.screenReadInFlight = false
        })
        const screen = read.answer
        moment = read.moment
        sample = this.pendingSample(entry, moment, sequence)
        if (!sample) {
          return
        }
        // The line tail can miss dialogs whose cursor sits above their options.
        const reason = screen && moment.screenBlockedReason(screen)
        if (reason) {
          this.settle(entry, sample.blocked(reason))
          return
        }
      }
      const { verdict } = sample
      if (verdict.kind === 'ready-weak') {
        this.settle(entry, sample.ready())
        return
      }
      if (verdict.kind !== 'pending') {
        return
      }
      const restTitleRead = sample.isQuiet('closed')
        ? this.restTitleReads.confirm(entry.pty, sequence)
        : null
      if (restTitleRead) {
        if (await restTitleRead) {
          this.pendingSample(entry, this.look(entry), sequence)
        }
        return
      }
      const lane = verdict.quietForeground
      if (lane === 'closed') {
        await this.readTitleOnlyQuietForeground(entry, sample, sequence)
        return
      }
      // Why quiet before the read too: a streaming or not-yet-painted pane cannot settle, so it
      // must not pay a process inspection every tick for a whole turn.
      if (!entry.foregroundPollInFlight && sample.isQuiet(lane)) {
        const foregroundRead = moment.readForeground()
        if (!foregroundRead) {
          return
        }
        entry.foregroundPollInFlight = true
        startedForegroundPoll = true
        const { answer: foreground, moment: afterRead } = await foregroundRead
        const current = this.pendingSample(entry, afterRead, sequence)
        if (
          foreground &&
          !isShellProcess(foreground) &&
          current?.verdict.kind === 'pending' &&
          current.verdict.quietForeground === lane &&
          current.isQuiet(lane)
        ) {
          this.settle(entry, current.ready())
        }
      }
    } catch {
      // Transient process inspection errors do not retire the waiter.
    } finally {
      if (startedForegroundPoll) {
        entry.foregroundPollInFlight = false
      }
    }
  }

  private tickGjcLaunch(entry: IdlePollEntry, launch: GjcLaunchReadiness): void {
    const { waiter, pty } = entry
    if (!this.entries.has(entry)) {
      return
    }
    if (
      pty.incarnationId !== launch.incarnationId ||
      !this.deps.stillNamesPty(waiter.handle, pty)
    ) {
      this.deps.reject(waiter, 'terminal_handle_stale')
      return
    }
    if (Date.now() >= launch.deadlineAt) {
      this.deps.reject(waiter, 'timeout')
      return
    }
    const screen = readGjcLaunchScreen(this.deps, pty)
    if (screen === 'ready') {
      this.settle(entry, buildPtyTerminalWaitResult(waiter.handle, 'tui-idle', pty))
    } else if (screen) {
      this.settle(entry, buildPtyTerminalWaitBlockedResult(waiter.handle, 'tui-idle', pty, screen))
    }
  }

  /** A closed lane normally settles on evidence alone. A pane identified only by its retained
   *  title (no launch, foreground or command authority) may be holding for a composer the live
   *  process never draws: `claude --help | less` leaves Claude's name over a pager. Read the quiet
   *  foreground once per quiet stretch; when it is a known non-agent, the paint gate reads it on the
   *  re-sample and the any-byte rule decides. Launched or foreground-recognized agents never pay
   *  this read (STA-14925). */
  private async readTitleOnlyQuietForeground(
    entry: IdlePollEntry,
    sample: IdlePollSample,
    sequence: number
  ): Promise<void> {
    const { pty } = entry
    const { ptyId } = sample
    // Why paint first: before the command paints anything, no foreground answer can make it ready.
    // Why idle only: the answer feeds the paint gate, which cannot turn a permission or working title ready.
    if (
      (pty.lastAgentStatus ?? 'idle') !== 'idle' ||
      entry.foregroundPollInFlight ||
      this.deps.getPaneAgent(ptyId) !== null ||
      !sample.isQuiet('closed') ||
      !this.deps.hasCommandPainted(ptyId)
    ) {
      return
    }
    const outputClockAt = outputClockOf(this.deps, pty)
    const last = this.quietForegroundRead(ptyId)
    // Why per pane: every wait on it shares one read in flight and its answer for the quiet
    // stretch; a failed read says nothing, so it is retried after the interval, not every sweep.
    if (last && (last.process !== null || Date.now() - last.readAt < FAILED_FOREGROUND_RETRY_MS)) {
      return
    }
    const foregroundRead = this.deps.getForegroundProcess(ptyId)
    if (!foregroundRead) {
      return
    }
    const read: QuietForegroundRead = { pty, outputClockAt, sequence, readAt: Date.now() }
    this.quietForegroundByPtyId.set(ptyId, read)
    entry.foregroundPollInFlight = true
    try {
      // Why kept when this wait ended: the pane's other waits read the answer from the cache.
      const process = await foregroundRead.catch(() => null)
      if (this.quietForegroundByPtyId.get(ptyId) !== read) {
        return
      }
      read.process = process
      // Why a tick now, not settling here: the weak-ready path reads the cached answer and checks
      // the rendered screen for a blocker first; waiting for the next sweep could outlast a short wait.
      // Every wait on the pane, not only the one that asked: that one may have ended meanwhile.
      if (process !== null) {
        queueMicrotask(() => this.tickPane(ptyId))
      }
    } finally {
      entry.foregroundPollInFlight = false
    }
  }

  private settle(entry: IdlePollEntry, result: RuntimeTerminalWait): void {
    this.stop(entry)
    this.deps.resolve(entry.waiter, result)
  }

  private stop(entry: IdlePollEntry): void {
    if (!this.entries.delete(entry)) {
      return
    }
    const { ptyId } = entry.pty
    const paneEntries = this.entriesByPtyId.get(ptyId)
    paneEntries?.delete(entry)
    if (!paneEntries?.size) {
      this.entriesByPtyId.delete(ptyId)
      this.quietForegroundByPtyId.delete(ptyId)
      this.restTitleReads.forget(ptyId)
      clearTimeout(this.recheckTimers.get(ptyId))
      this.recheckTimers.delete(ptyId)
    }
    entry.waiter.cancelIdlePoll = null
    if (this.entries.size === 0 && this.sweepTimer) {
      clearInterval(this.sweepTimer)
      this.sweepTimer = null
    }
  }
}
