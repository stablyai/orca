import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'

export type StructuredMailStatus = Pick<
  AgentSessionStatusSummary,
  'sessionId' | 'status' | 'hostExecutionPhase'
>

/** When the lane must settle a mailbox's earlier sends again, and when a session's status matters to
 *  its mail. Settling asks the chat what became of every send still out, so it runs only when
 *  something those sends wait on moved: never per arrival or page. In memory only: a restart settles
 *  every mailbox once, as nothing here is known yet. */
export class StructuredMailSettledState {
  /** The owner a mailbox was last settled for, and its change count then. */
  private readonly settled = new Map<string, { owner: string | null; change: number }>()
  private readonly changes = new Map<string, number>()
  /** Each session's last status and fence. */
  private readonly edges = new Map<string, { key: string; fence: number | null; ready: boolean }>()

  /** Something its sends wait on moved: a journal edge, a cleanup, a handover dropping one. */
  invalidate(mailboxHandle: string): void {
    this.changes.set(mailboxHandle, (this.changes.get(mailboxHandle) ?? 0) + 1)
  }

  needsSettling(mailboxHandle: string, owner: string | null): boolean {
    const last = this.settled.get(mailboxHandle)
    return last?.owner !== owner || last.change !== (this.changes.get(mailboxHandle) ?? 0)
  }

  /** Settle under the change count read before it, so a change during the settle runs it again. */
  async settle<T>(mailboxHandle: string, owner: string | null, run: () => Promise<T>): Promise<T> {
    const change = this.changes.get(mailboxHandle) ?? 0
    const settled = await run()
    this.settled.set(mailboxHandle, { owner, change })
    return settled
  }

  /** No send of it is left in any chat. */
  forget(mailboxHandle: string): void {
    this.settled.delete(mailboxHandle)
    this.changes.delete(mailboxHandle)
  }

  /** A status callback matters to mail only when the status or the session's fence (a reattach) moved:
   *  what its journal changes is its watch's to hear. Attention is recorded too, so the turn that
   *  follows an answer is a change. */
  statusChanged(
    { sessionId, status, hostExecutionPhase }: StructuredMailStatus,
    fence: number | null,
    onReady: () => void
  ): boolean {
    const ready = hostExecutionPhase === 'ready'
    const previous = this.edges.get(sessionId)
    if (status === null && !ready) {
      this.edges.delete(sessionId)
      return true
    }
    const key = `${status}:${fence}`
    if (previous?.key !== key || previous.ready !== ready) {
      this.edges.set(sessionId, { key, fence, ready })
    }
    const statusChanged = status === null || previous?.key !== key
    const agentReady = ready && (!previous?.ready || previous.fence !== fence)
    if (agentReady && (!statusChanged || status === 'working' || status === 'attention')) {
      onReady()
    }
    return statusChanged
  }

  forgetSession(sessionId: string): void {
    this.edges.delete(sessionId)
  }
}
