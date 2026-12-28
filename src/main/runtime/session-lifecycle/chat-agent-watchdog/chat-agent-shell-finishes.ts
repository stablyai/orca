import { isChatAgentSuspension } from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'

const FINISH_MAX_AGE_MS = 30_000

/** The shell's last reported exit code per terminal, for an exit a later foreground read confirms. */
export class ChatAgentShellFinishes {
  private readonly byPty = new Map<
    string,
    { exitCode: number | null; at: number; confirming: boolean }
  >()
  /** Terminals whose agent was stopped: commands run after it (`ls` returns 0) don't end the suspension. */
  private readonly suspended = new Set<string>()

  note(ptyId: string, exitCode: number | null, at: number): void {
    this.byPty.set(ptyId, { exitCode, at, confirming: !isChatAgentSuspension(exitCode) })
    if (isChatAgentSuspension(exitCode)) {
      this.suspended.add(ptyId)
    }
  }

  /** The agent's finish awaits its foreground read: a shell command finishing meanwhile is not the agent's. */
  isConfirming(ptyId: string): boolean {
    return this.byPty.get(ptyId)?.confirming === true
  }

  settle(ptyId: string, at: number): void {
    const finish = this.byPty.get(ptyId)
    if (finish?.at === at) {
      this.byPty.set(ptyId, { ...finish, confirming: false })
    }
  }

  /** The agent is in front again (`fg` or a new launch). */
  forget(ptyId: string): void {
    this.byPty.delete(ptyId)
    this.suspended.delete(ptyId)
  }

  isSuspended(ptyId: string): boolean {
    return this.suspended.has(ptyId)
  }

  /** The exit's code: the one reported, else a recent finish's. A suspension (Ctrl+Z) is kept, not taken: the
   *  agent still holds its session until `fg`. */
  take(ptyId: string, reported: number | null, at: number): number | null | 'suspended' {
    const finish = this.byPty.get(ptyId)
    if (this.suspended.has(ptyId) || isChatAgentSuspension(reported)) {
      return 'suspended'
    }
    this.byPty.delete(ptyId)
    return reported === null && finish && at - finish.at < FINISH_MAX_AGE_MS
      ? finish.exitCode
      : reported
  }
}
