import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground-verdict'
import type { CommandPaintMarks } from '../input/terminal-command-paint'
import { CommandFinishArbiter, commandMarkAgent } from './command-finish-arbiter'
import { notifyWorktreeActivity } from '../../../workspaces/catalog/worktree-activity-signal'
import {
  RunningTerminalCommand,
  type TerminalCommandRun
} from '#shared/notifications/long-running-command'

export type ShellCommandMarksHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  /** False on a host that can never find the agent in front. */
  hostProvesAgent(ptyId: string): boolean
  readForeground(ptyId: string, agent: TuiAgent): Promise<LaunchedAgentForeground>
  /** A finish mark arrived; whose it is may take a foreground read to settle. */
  onFinishMark(ptyId: string): void
  /** The shell is back in front; `run` is the finished command's, if its start was seen. */
  onFinished(ptyId: string, exitCode: number | null, run: TerminalCommandRun | undefined): void
}

/** Follows each PTY's OSC 133 command marks and settles which finishes are the shell's own. */
export class ShellCommandMarks {
  /** Each PTY's running command, from its OSC 133;C until its finish mark or exit. */
  private readonly running = new Map<string, RunningTerminalCommand>()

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
        this.applyFinish(ptyId, lanes.authority.exitCode)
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
    this.finishes.note(ptyId, { authority: { exitCode } })
  }

  noteStarted(ptyId: string): void {
    this.finishes.noteCommandStarted(ptyId, 'authority')
    // After the settle above: a mark it releases belongs to the command before this one.
    this.running.set(ptyId, new RunningTerminalCommand())
  }

  noteOutput(ptyId: string, data: string): void {
    this.running.get(ptyId)?.noteOutput(data)
  }

  noteAgentTitle(ptyId: string): void {
    this.running.get(ptyId)?.noteAgent()
  }

  noteGap(ptyId: string): void {
    this.running.get(ptyId)?.noteGap()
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
    this.running.delete(ptyId)
  }

  private applyFinish(ptyId: string, exitCode: number | null): void {
    // Before the probe the mark starts: its status tells a user's quit from a signal (#9827).
    const run = this.running.get(ptyId)?.finish()
    this.running.delete(ptyId)
    const pty = this.host.getPty(ptyId)
    // Read before the finish retires the pane's launch evidence.
    if (run && pty && commandMarkAgent(pty)) {
      run.agent = true
    }
    this.host.onFinished(ptyId, exitCode, run)
  }
}
