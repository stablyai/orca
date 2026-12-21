import { isChatAgentSuspension } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'

const FINISH_MAX_AGE_MS = 30_000

type Finish = { exitCode: number | null; at: number }

/** The shell's last reported exit code per terminal, for an exit a later foreground read confirms. */
export class ChatAgentShellFinishes {
  private readonly byPty = new Map<string, Finish & { since?: Finish }>()

  /** A suspension outlives later finishes: an unrelated command's code cannot tell the stopped agent ended. Only
   *  `forget` (the agent seen in front again) or `endSuspension` clears it; the last finish since is kept for that. */
  note(ptyId: string, exitCode: number | null, at: number): void {
    const current = this.byPty.get(ptyId)
    if (current && isChatAgentSuspension(current.exitCode)) {
      current.since = { exitCode, at }
    } else {
      this.byPty.set(ptyId, { exitCode, at })
    }
  }

  /** The stopped agent's end is proven: the finish that came with it (its `fg`, or `kill %1`) answers for it. */
  endSuspension(ptyId: string): void {
    const since = this.byPty.get(ptyId)?.since
    if (since) {
      this.byPty.set(ptyId, since)
    } else {
      this.byPty.delete(ptyId)
    }
  }

  isSuspended(ptyId: string): boolean {
    return isChatAgentSuspension(this.byPty.get(ptyId)?.exitCode ?? null)
  }

  forget(ptyId: string): void {
    this.byPty.delete(ptyId)
  }

  /** The exit's code: the one reported, else a recent finish's. A suspension (Ctrl+Z) is kept, not taken: the
   *  agent still holds its session until `fg`. */
  take(ptyId: string, reported: number | null, at: number): number | null | 'suspended' {
    const finish = this.byPty.get(ptyId)
    if (isChatAgentSuspension(finish?.exitCode ?? null) || isChatAgentSuspension(reported)) {
      return 'suspended'
    }
    this.byPty.delete(ptyId)
    return reported === null && finish && at - finish.at < FINISH_MAX_AGE_MS
      ? finish.exitCode
      : reported
  }
}
