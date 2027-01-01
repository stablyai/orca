import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { createOsc133CommandFinishedScanner } from '#shared/terminal/output/terminal-osc133-command-finished'
import type { DraftPasteMarkerSignal } from '#shared/agent-launch/catalog/tui-agent-config-types'
import {
  createDraftPasteReadyScannerGroup,
  type DraftPasteReadyScannerGroup
} from '#shared/agent-launch/startup/readiness/draft-paste-ready-scanner-group'
import { AGENT_PAINT_SIGNALS } from './terminal-agent-paint-signal'
import {
  normalizeTerminalChunk,
  type TerminalChunkActivity
} from '../output/terminal-ansi-normalization'
import { commandMarkAgent } from '../output/command-finish-arbiter'
import type { TerminalReportHolder } from './terminal-command-paint-record'

// eslint-disable-next-line no-control-regex -- control bytes are exactly what is not visible.
const VISIBLE_CHARACTER_RE = /[^\s\u0000-\u001f\u007f-\u009f]/

function hasVisibleText(normalizedText: string): boolean {
  return VISIBLE_CHARACTER_RE.test(stripAnsiEscapeSequences(normalizedText))
}

/** The finished program's reports, retired by identity at its finish. */
type FinishedReports = {
  titleAt: number | null
  status: NonNullable<TerminalReportHolder['lastExplicitAgentStatus']> | null
}

function finishedReports(reports: TerminalReportHolder): FinishedReports {
  return {
    titleAt: reports.lastOscTitleAt ?? null,
    status: reports.lastExplicitAgentStatus ?? null
  }
}

const EMPTY_COMPOSER_GROUP: DraftPasteReadyScannerGroup = {
  observe: () => {},
  hasSeen: () => false
}

export type CommandPaintMarks = { finishHeld: boolean; heldFinishStarted: boolean }

/** OSC 133;C follows the prompt/echo; only visible bytes after it prove the running command painted. */
export class TerminalCommandPaint {
  private awaitingPaint = false
  private gjcScreenActivityAt: number | null = null
  private gjcHasTornOutput = false
  private gjcPaintRevision = 0
  /** Whether this process ever printed visible text, or lost output that may have held some. */
  private everPainted = false
  /** A fresh explicit-command launch whose command start has not painted yet. */
  private launchPaintArmed = false
  private repaintRequestable = false
  /** Between OSC 133;D and the next 133;C the shell owns the pane: no command is there to paint. */
  private betweenCommands = false
  /** When the current command started, or the reattach that hid its start; null before any marker. */
  private startedAt: number | null = null
  /** Whether this run saw the process start, or already fenced the reattach that hid it. */
  private reattach: 'unknown' | 'vouched' | 'armed' = 'unknown'
  /** A 133;C parsed since the last 133;D or reattach fence; later ones are the agent's own. */
  private startSeen = false
  /** A command finished or started since the reattach fence; lost output never erases it. */
  private boundarySinceReattach = false
  // Output lost before this process was proven could hide a boundary, so its retained frame can't be vouched.
  private gapSinceReattach = false
  private repaintOffered = false
  /** The last read finished a command and started the next. Its reports are stamped after this
   *  observer runs, so none of them count; at the next read they are retired by identity (a
   *  millisecond clock cannot order them) and that read's arrival starts the new command. */
  private startFollowsFinishInRead = false
  private retiredTitleAt: number | null = null
  private retiredStatus: object | null = null
  /** When a report restored across the reattach was admitted for the process now running. */
  private restoredReportAt: number | null = null
  private markerEndInChunk = -1
  private paintStartInChunk = 0
  private nextStartBeginsPaintSpan = true
  /** A finish mark in a pane with an agent, held until the foreground read says whose it was: the
   *  reports it would retire. */
  private heldFinish: FinishedReports | null = null
  /** Armed at each command start; absent before the first marker, where no command is attributable. */
  private composers: DraftPasteReadyScannerGroup | null = null
  private readonly scanner = createOsc133CommandFinishedScanner(
    () => {
      this.nextStartBeginsPaintSpan = true
    },
    (endInChunk) => {
      if (this.nextStartBeginsPaintSpan) {
        this.paintStartInChunk = endInChunk
      }
      this.nextStartBeginsPaintSpan = false
      this.markerEndInChunk = endInChunk
    }
  )

  /** What the arbiter must hear: a finish held for its read (`settleHeldFinish`), and a command
   *  start that proved a held finish the shell's. */
  observe(
    data: string,
    normalizedText: string,
    at: number,
    reports: TerminalReportHolder,
    gjcActivity?: TerminalChunkActivity
  ): CommandPaintMarks {
    this.everPainted ||= hasVisibleText(normalizedText)
    if (this.startFollowsFinishInRead) {
      this.startFollowsFinishInRead = false
      this.startedAt = at
      this.retiredTitleAt = reports.lastOscTitleAt ?? null
      this.retiredStatus = reports.lastExplicitAgentStatus ?? null
    }
    this.markerEndInChunk = -1
    this.paintStartInChunk = 0
    this.nextStartBeginsPaintSpan = !this.startSeen
    let finishEnd = this.scanner.scan(data)
    const marks: CommandPaintMarks = { finishHeld: false, heldFinishStarted: false }
    // A command start before the read answers: the held finish counts, as before.
    if (this.heldFinish && this.markerEndInChunk !== -1) {
      this.settleHeldFinish(true)
      marks.heldFinishStarted = true
    }
    // Record this chunk's activity after any held finish it settles, so a `133;C` read keeps it.
    if (gjcActivity !== undefined) {
      this.gjcHasTornOutput = gjcActivity === 'query-prefix' || gjcActivity === 'unknown-prefix'
      if (gjcActivity === 'other' || gjcActivity === 'unknown-prefix') {
        this.gjcScreenActivityAt = at
        this.gjcPaintRevision += 1
      }
    }
    // Why hold: agents (Devin) print their own 133;D at each turn's end; only the shell's ends the command.
    if (finishEnd > this.markerEndInChunk && commandMarkAgent(reports) !== null) {
      this.heldFinish = finishedReports(reports)
      marks.finishHeld = true
      finishEnd = -1
    }
    if (finishEnd > this.markerEndInChunk) {
      // Why keep plain paint: with the shell in front, a command that printed and returned (a
      // background launch) is at rest; but no agent's composer, nor its ready screen (the evidence
      // source closes screen lanes here), speaks for whatever starts next.
      if (this.markerEndInChunk !== -1) {
        this.settlePaint(
          !hasVisibleText(normalizeTerminalChunk(data.slice(this.markerEndInChunk)).text),
          true
        )
      } else {
        // Its last output and the prompt after the finish, however the reads split.
        this.notePaint(normalizedText)
      }
      this.finishCommand(finishedReports(reports))
      return marks
    }
    if (this.markerEndInChunk !== -1) {
      // Why only at a boundary: an agent that writes its own 133;C mid-session is not a new command.
      // Why a finish before it too: then this C starts the next command, not the agent's own.
      if (!this.startSeen || finishEnd !== -1) {
        this.startedAt = at
        this.startSeen = true
        this.startFollowsFinishInRead = finishEnd !== -1
        this.restoredReportAt = null
        this.boundarySinceReattach = this.reattach === 'armed'
        // Why identity too: a report from the last command can share this read's millisecond.
        if (finishEnd === -1) {
          this.retiredTitleAt = reports.lastOscTitleAt ?? null
          this.retiredStatus = reports.lastExplicitAgentStatus ?? null
        }
      }
      // A later start in the same command can come from the app. Preserve earlier paint in this
      // read, but keep the latest start as the composer's boundary.
      this.runCommand(data, normalizedText)
      return marks
    }
    // Between commands too: a prompt after the finish paints, as it does in the finish's read.
    this.notePaint(normalizedText)
    if (this.betweenCommands) {
      return marks
    }
    this.observeComposers(data)
    return marks
  }

  private notePaint(normalizedText: string): void {
    if (this.awaitingPaint && hasVisibleText(normalizedText)) {
      this.settlePaint(false, this.startedAt !== null)
      this.repaintRequestable = false
    }
  }

  /** `started`: a command start is known, so the paint is no shell banner or echoed line. */
  private settlePaint(awaiting: boolean, started: boolean): void {
    this.awaitingPaint = awaiting
    this.launchPaintArmed &&= awaiting || !started
  }

  private finishCommand({ titleAt, status }: FinishedReports): void {
    this.gjcScreenActivityAt = null
    this.heldFinish = null
    this.betweenCommands = true
    this.boundarySinceReattach = this.reattach === 'armed'
    // Why identity at the finish: a gap later clears betweenCommands, and the finished
    // program's reports must stay retired even then.
    this.retiredTitleAt = titleAt
    this.retiredStatus = status
    this.startSeen = false
    this.repaintRequestable = false
    this.composers = EMPTY_COMPOSER_GROUP
  }

  /** A span from the read's start uses the carry-normalized read, so a split escape is no paint. */
  private runCommand(data: string, normalizedText: string): void {
    const commandOutput = data.slice(this.markerEndInChunk)
    const paintText =
      this.paintStartInChunk === 0
        ? normalizedText
        : normalizeTerminalChunk(data.slice(this.paintStartInChunk)).text
    this.betweenCommands = false
    this.repaintRequestable = false
    this.settlePaint(!hasVisibleText(paintText), true)
    this.composers = createDraftPasteReadyScannerGroup(AGENT_PAINT_SIGNALS)
    this.observeComposers(commandOutput)
  }

  private observeComposers(data: string): void {
    if (!this.composers || data.length === 0) {
      return
    }
    this.composers.observe(data)
  }

  /** A reattached process's command start predates this observer, so only its next visible paint
   *  speaks for it; the screen it left may be an earlier program's. Once per process, and never for
   *  one this run saw start or whose command start it has parsed. `attached`: its output now reaches
   *  this observer, so a repaint it is asked for would be seen. */
  awaitReattachedPaint(at: number, attached: boolean): void {
    if (this.reattach === 'unknown' && this.startedAt === null) {
      this.gjcScreenActivityAt = null
      this.reattach = 'armed'
      this.startedAt = at
      this.startSeen = false
      this.awaitingPaint = true
      this.composers = null
    }
    if (attached && this.reattach === 'armed' && !this.repaintOffered) {
      this.repaintOffered = true
      this.repaintRequestable = this.awaitingPaint && !this.startSeen
    }
  }

  /** A fresh explicit-command launch: until its command paints, quiet alone does not make it idle. */
  awaitLaunchPaint(): void {
    if (this.startedAt === null && !this.betweenCommands) {
      this.awaitingPaint = true
    }
    this.launchPaintArmed = this.awaitingPaint
  }

  /** Armed and not painted: the open quiet lane must wait for paint. */
  awaitsLaunchPaint(): boolean {
    return this.launchPaintArmed && this.awaitingPaint
  }

  /** The foreground read for a held finish: the shell's ends the command; the agent's own changes nothing. */
  settleHeldFinish(shellFinished: boolean): void {
    const held = this.heldFinish
    this.heldFinish = null
    if (held && shellFinished) {
      this.finishCommand(held)
    }
  }

  /** This run saw the process start: drop a fence a racing inventory armed before any command start.
   *  Until its first paint, the pane's text is an earlier process's. */
  vouchSpawn(): void {
    if (this.reattach === 'armed' && !this.startSeen) {
      this.startedAt = null
      this.awaitingPaint = this.repaintRequestable = false
    }
    this.awaitingPaint ||= !this.everPainted
    this.reattach = 'vouched'
  }

  sawSpawn(): boolean {
    return this.reattach === 'vouched'
  }

  /** Output was lost: paint and boundaries since are unknown. A reattached process's retained frame
   *  is never vouched after one, and a fence still awaiting its command holds until a fresh paint;
   *  otherwise every report and any paint count, as with no markers, except the reports a seen
   *  boundary already retired. */
  noteGap(): void {
    this.gjcScreenActivityAt = null
    this.everPainted = true
    this.scanner.reset()
    this.heldFinish = null
    this.gapSinceReattach ||= this.reattach !== 'vouched'
    if (this.awaitsReattachedCommand()) {
      // A gap only arrives on a live stream, so the program can be asked to repaint again.
      this.awaitingPaint = this.repaintRequestable = true
      return
    }
    this.startedAt = null
    this.startSeen = false
    this.startFollowsFinishInRead = false
    this.betweenCommands = false
    this.awaitingPaint = this.repaintRequestable = this.launchPaintArmed = false
    this.composers = null
    this.restoredReportAt = null
  }

  /** A command finished or started since the reattach fence: the program it hid may be gone. */
  hasBoundarySinceReattach(): boolean {
    return this.boundarySinceReattach
  }

  /** A reattach fence with no command boundary since: the program it hid is still the one running. */
  awaitsReattachedCommand(): boolean {
    return this.reattach === 'armed' && !this.startSeen && !this.betweenCommands
  }

  admitRestoredReport(at: number): void {
    this.restoredReportAt = at
  }

  /** Whether the pane's status, last titled at `titleObservedAt`, speaks for the command now running. */
  isCurrentStatus(titleObservedAt: number | null | undefined): boolean {
    return this.isCurrentReport(
      Math.max(titleObservedAt ?? -Infinity, this.restoredReportAt ?? -Infinity)
    )
  }

  /** Whether this title or status is one a finish-then-start read carried or left in place. */
  isRetired(report: { titleAt?: number | null; status?: object | null }): boolean {
    return (
      (report.titleAt != null && report.titleAt === this.retiredTitleAt) ||
      (report.status != null && report.status === this.retiredStatus)
    )
  }

  /** A ledger saved at quit proved the retained frame is this reattached command's own paint. */
  vouchRetainedPaint(): void {
    if (this.awaitsReattachedCommand() && !this.gapSinceReattach) {
      this.awaitingPaint = this.repaintRequestable = false
    }
  }

  /** True once per reattach while nothing has painted: the one repaint request it allows. */
  takeReattachedRepaintRequest(): boolean {
    const take = this.repaintRequestable
    this.repaintRequestable = false
    return take
  }

  /** No host was asked (a phone or remote desktop owned the grid, or it failed): keep the request. */
  returnReattachedRepaintRequest(): void {
    if (this.awaitingPaint && this.awaitsReattachedCommand()) {
      this.repaintRequestable = true
    }
  }

  /** Whether the agent's own report at `observedAt` speaks for the command now running. */
  isCurrentReport(observedAt: number | null | undefined): boolean {
    return (
      !this.betweenCommands &&
      !this.startFollowsFinishInRead &&
      // Until the foreground read answers, the finished program's reports may be the shell's now.
      this.heldFinish === null &&
      (this.startedAt === null || (typeof observedAt === 'number' && observedAt >= this.startedAt))
    )
  }

  /** A command finished and no next one started: the shell owns the pane. */
  isBetweenCommands(): boolean {
    return this.betweenCommands
  }

  get gjcScreenRevision(): number {
    return this.gjcPaintRevision
  }

  /** Unknown or torn output cannot corroborate the GJC launch composer. */
  hasQuietGjcScreen(now: number, quietMs: number): boolean {
    const at = this.gjcScreenActivityAt
    return !this.gjcHasTornOutput && at !== null && now - at >= quietMs && this.isCurrentReport(at)
  }

  hasPainted(): boolean {
    return !this.awaitingPaint
  }

  /** It painted, it is still the command in front, and its start is known (a 133;C this run, or
   *  the reattach that hid it). Markerless panes never are. */
  hasAttributedPaint(): boolean {
    return (
      !this.awaitingPaint &&
      this.startedAt !== null &&
      !this.betweenCommands &&
      !this.startFollowsFinishInRead
    )
  }

  /** Whether the agent's own composer marker has arrived since the command started; before any
   *  marker, whether it painted, like `hasPainted`. */
  hasAgentComposer(signal: DraftPasteMarkerSignal): boolean {
    return this.composers === null ? !this.awaitingPaint : this.composers.hasSeen(signal)
  }
}
