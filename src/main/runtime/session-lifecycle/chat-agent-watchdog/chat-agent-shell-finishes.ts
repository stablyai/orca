import { isChatAgentSuspension } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'

const FINISH_MAX_AGE_MS = 30_000

/** The shell's last reported exit code per terminal, for an exit a later foreground read confirms. */
export class ChatAgentShellFinishes {
  private readonly byPty = new Map<string, { exitCode: number | null; at: number }>()

  /** A suspension outlives later finishes: an unrelated command's code cannot tell the stopped agent ended. Only
   *  `forget` (the agent seen in front again) clears it. */
  note(ptyId: string, exitCode: number | null, at: number): void {
    if (!isChatAgentSuspension(this.byPty.get(ptyId)?.exitCode ?? null)) {
      this.byPty.set(ptyId, { exitCode, at })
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
