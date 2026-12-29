import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { ClaudeOwedNotificationExpiryTimers } from '#shared/agent-hook-listener/providers/claude/background-tasks/claude-owed-notification-expiry-timers'
import { dshHookPaneKey } from '#shared/agent-hook-listener/providers/dsh/dsh-child-liveness'
import { DshChildLivenessExpiryTimers } from '#shared/agent-hook-listener/providers/dsh/dsh-child-liveness-expiry-timers'
import type { AgentStatusApplier } from '../ingest/agent-status-applier'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { HookServerRun } from '../transport/hook-server-run'

type Row = EnrichedAgentHookEventPayload | null | undefined

/** Settles a row held open by child work whose end no hook will report: a Claude notification that
 *  never came, a dsh child gone quiet. */
export class ChildWorkExpiry {
  private readonly claudeOwedNotifications: ClaudeOwedNotificationExpiryTimers
  private readonly dshChildLiveness: DshChildLivenessExpiryTimers

  constructor(
    private readonly state: HookListenerState,
    private readonly run: Pick<HookServerRun, 'isOpen' | 'env'>,
    private readonly restate: AgentStatusApplier['restate']
  ) {
    this.claudeOwedNotifications = new ClaudeOwedNotificationExpiryTimers(state)
    this.dshChildLiveness = new DshChildLivenessExpiryTimers(state)
  }

  private readonly publishSettledRow = (row: AgentHookEventPayload): void => {
    if (this.run.isOpen) {
      this.restate(row)
    }
  }

  followRow(before: Row, after: Row): void {
    if (before && (!after || before.paneKey !== after.paneKey)) {
      this.dshChildLiveness.clear(before.paneKey)
    }
    if (after) {
      this.claudeOwedNotifications.arm(after.paneKey, this.publishSettledRow)
      this.dshChildLiveness.arm(after.paneKey, this.publishSettledRow)
    }
  }

  /** A dsh hook that changes no row still proves its child alive. */
  followIgnoredHook(source: string, body: unknown): void {
    if (source === 'dsh') {
      const paneKey = dshHookPaneKey(this.state, body, this.run.env)
      if (paneKey) {
        this.dshChildLiveness.arm(paneKey, this.publishSettledRow)
      }
    }
  }

  clear(): void {
    this.claudeOwedNotifications.clearAll()
    this.dshChildLiveness.clearAll()
  }
}
