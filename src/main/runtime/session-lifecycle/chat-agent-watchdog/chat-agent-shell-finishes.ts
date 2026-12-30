import { isChatAgentSuspension } from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'

const FINISH_MAX_AGE_MS = 30_000

/** `endedStopped`: the stopped agent ended without coming back to the front, so no finish code is its own. */
type Finish = { exitCode: number | null; at: number; endedStopped?: true }

/** The shell's last reported exit code per terminal, for an exit a later foreground read confirms. */
export class ChatAgentShellFinishes {
  private readonly byPty = new Map<string, Finish>()

  /** A suspension outlives later finishes: an unrelated command's code (`kill %1`'s 0 too) cannot tell how the
   *  stopped agent ended. Only `forget` (the agent running again) or `endSuspension` clears it. */
  note(ptyId: string, exitCode: number | null, at: number): void {
    const current = this.byPty.get(ptyId)
    if (!current || (!isChatAgentSuspension(current.exitCode) && !current.endedStopped)) {
      this.byPty.set(ptyId, { exitCode, at })
    }
  }

  /** The stopped agent's end is proven while it was still stopped. */
  endSuspension(ptyId: string, at: number): void {
    this.byPty.set(ptyId, { exitCode: null, at, endedStopped: true })
  }

  /** A finish was reported since the last exit took one or the agent ran again. */
  has(ptyId: string): boolean {
    return this.byPty.has(ptyId)
  }

  isSuspended(ptyId: string): boolean {
    return isChatAgentSuspension(this.byPty.get(ptyId)?.exitCode ?? null)
  }

  forget(ptyId: string): void {
    this.byPty.delete(ptyId)
  }

  /** The exit's code: the one reported, else a recent finish's. A suspension (Ctrl+Z) is kept, not taken: the
   *  agent still holds its session until `fg`. An agent that ended stopped answers `ended-stopped` whatever the
   *  report, which is another command's. */
  take(
    ptyId: string,
    reported: number | null,
    at: number
  ): number | null | 'suspended' | 'ended-stopped' {
    const finish = this.byPty.get(ptyId)
    if (finish?.endedStopped) {
      this.byPty.delete(ptyId)
      return 'ended-stopped'
    }
    if (isChatAgentSuspension(finish?.exitCode ?? null) || isChatAgentSuspension(reported)) {
      return 'suspended'
    }
    this.byPty.delete(ptyId)
    return reported === null && finish && at - finish.at < FINISH_MAX_AGE_MS
      ? finish.exitCode
      : reported
  }
}
