import type { AgentCliUpdateAgent } from '../../../../../src/shared/agent-launch/installation/agent-cli-update'

// A finish queues the next check. Its RPC answer may arrive before, during or after that check.
export class HostAgentCliRefreshes {
  private readonly checks = new Map<string, number>()
  readonly stale = new Set<AgentCliUpdateAgent>()
  private readonly shared = new Set<string>()
  private started = 0
  private completed = 0

  queue(runId: string): boolean {
    if (this.checks.has(runId)) {
      if (this.phase(runId) !== 'read') {
        this.shared.add(runId)
      }
      return false
    }
    this.checks.set(runId, this.started + 1)
    if (this.checks.size > 32) {
      const oldest = this.checks.keys().next()
      if (!oldest.done) {
        this.checks.delete(oldest.value)
        this.shared.delete(oldest.value)
      }
    }
    return true
  }

  start(): void {
    this.started++
    this.stale.clear()
  }

  succeed(): void {
    this.completed = this.started
  }

  // A second signal that joined a failed read still gets its one retry.
  fail(): boolean {
    let retry = false
    for (const [id, check] of this.checks) {
      if (check === this.started) {
        if (this.shared.delete(id)) {
          this.checks.set(id, this.started + 1)
          retry = true
        } else {
          this.checks.delete(id)
        }
      }
    }
    return retry
  }

  phase(runId?: string): 'pending' | 'reading' | 'read' {
    const check = runId && this.checks.get(runId)
    if (!check || check > this.started) {
      return 'pending'
    }
    return check <= this.completed ? 'read' : 'reading'
  }
}
