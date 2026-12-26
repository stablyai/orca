import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground-verdict'
import type { CommandPaintMarks } from '../input/terminal-command-paint'
import { CommandFinishArbiter, commandMarkAgent } from './command-finish-arbiter'
import { notifyWorktreeActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import type { StopMoment } from '../../session-lifecycle/chat-agent-watchdog/agent-process-start-order'

export type ShellCommandMarksHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  /** False on a host that can never find the agent in front. */
  hostProvesAgent(ptyId: string): boolean
  readForeground(ptyId: string, agent: TuiAgent): Promise<LaunchedAgentForeground>
  /** A finish mark arrived; whose it is may take a foreground read to settle. */
  onFinishMark(ptyId: string): void
  /** The shell is back in front; `startedAt` is when the finished command began, if seen. */
  /** When a finish mark arrived, read as it arrives before any foreground read can hold it. */
  markedAt(exitCode: number | null): StopMoment
  onStarted(ptyId: string): void
  onFinished(
    ptyId: string,
    exitCode: number | null,
    startedAt: number | undefined,
    markedAt: StopMoment
  ): void
}

/** Follows each PTY's OSC 133 command marks and settles which finishes are the shell's own. */
export class ShellCommandMarks {
  /** When each PTY's running command started (OSC 133;C), until its finish mark or exit. */
  private readonly startedAt = new Map<string, number>()

  private readonly finishes = new CommandFinishArbiter({
    agentFor: (ptyId) => {
      const pty = this.host.getPty(ptyId)
      // A host that can never find the agent in front keeps every mark, as before.
      return pty && this.host.hostProvesAgent(ptyId) ? commandMarkAgent(pty) : null
    },
    incarnationOf: (ptyId) => this.host.getPty(ptyId)?.incarnationId,
    readForeground: (ptyId, agent) => this.host.readForeground(ptyId, agent),
    finish: (ptyId, lanes) => {
      if (lanes.paint) {
        this.host.getPty(ptyId)?.commandPaint?.settleHeldFinish(true)
      }
      if (lanes.authority) {
        this.applyFinish(ptyId, lanes.authority.exitCode, lanes.authority.markedAt)
        // The command may have run git worktree add/remove; the repo's metadata backstop re-checks (throttled).
        notifyWorktreeActivity(this.host.getPty(ptyId)?.worktreeId)
      }
    },
    dismiss: (ptyId, lanes) => {
      if (lanes.paint) {
        this.host.getPty(ptyId)?.commandPaint?.settleHeldFinish(false)
      }
    }
  })

  constructor(private readonly host: ShellCommandMarksHost) {}

  /** An OSC 133;D: in a pane with an agent it counts once the foreground read finds the shell. */
  noteFinished(ptyId: string, exitCode: number | null): void {
    this.host.onFinishMark(ptyId)
    this.finishes.note(ptyId, { authority: { exitCode, markedAt: this.host.markedAt(exitCode) } })
  }

  noteStarted(ptyId: string): void {
    this.finishes.noteCommandStarted(ptyId, 'authority')
    // After the settle above: a mark it releases belongs to the command before this one.
    this.startedAt.set(ptyId, Date.now())
    this.host.onStarted(ptyId)
  }

  notePaintMarks(ptyId: string, marks: CommandPaintMarks): void {
    if (marks.heldFinishStarted) {
      this.finishes.noteCommandStarted(ptyId, 'paint')
    }
    if (marks.finishHeld) {
      this.finishes.note(ptyId, { paint: true })
    }
  }

  forget(ptyId: string): void {
    this.startedAt.delete(ptyId)
  }

  private applyFinish(ptyId: string, exitCode: number | null, markedAt: StopMoment): void {
    // Before the probe the mark starts: its status tells a user's quit from a signal (#9827).
    const startedAt = this.startedAt.get(ptyId)
    this.startedAt.delete(ptyId)
    this.host.onFinished(ptyId, exitCode, startedAt, markedAt)
  }
}
