import type { AgentHookEventPayload } from '../../listener-event'
import type { HookListenerState } from '../../listener-state'
import { CodexSubagentPollScheduler } from '../../transcripts/codex-subagent-poll-scheduler'
import {
  DSH_CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS,
  dshChildLivenessDeadline,
  settleHeldDshLeadStatus
} from './dsh-child-liveness'

type PublishRow = (row: AgentHookEventPayload) => void

/** Wake the local/remote execution host when silent DSH background children expire without SubagentStop. */
export class DshChildLivenessExpiryTimers {
  private readonly wakeups = new CodexSubagentPollScheduler<PublishRow>(0, (paneKey, publish) =>
    this.restate(paneKey, publish)
  )

  constructor(private readonly state: HookListenerState) {}

  /** Call whenever a pane's row or DSH child state changes; `publish` applies the restated row as the host would. */
  arm(paneKey: string, publish: PublishRow): void {
    const deadline = dshChildLivenessDeadline(this.state, paneKey)
    if (deadline === undefined) {
      this.wakeups.clear(paneKey)
      return
    }
    // Cap delays after backward clock steps; restate rechecks the deadline and may re-arm.
    const delay = Math.min(
      DSH_CHILD_OPEN_TOOL_INACTIVITY_LIMIT_MS,
      Math.max(0, deadline - Date.now())
    )
    this.wakeups.schedule(paneKey, publish, delay)
  }

  clear(paneKey: string): void {
    this.wakeups.clear(paneKey)
  }

  clearAll(): void {
    this.wakeups.clearAll()
  }

  private restate(paneKey: string, publish: PublishRow): void {
    const deadline = dshChildLivenessDeadline(this.state, paneKey)
    if (deadline === undefined) {
      return
    }
    const now = Date.now()
    // Why: a timer can fire before the wall clock reaches the deadline, or child hooks may have extended it.
    if (deadline > now) {
      this.arm(paneKey, publish)
      return
    }
    const row = this.state.lastStatusByPaneKey.get(paneKey)
    const payload = settleHeldDshLeadStatus(this.state, paneKey, now)
    if (!row || !payload) {
      return
    }
    // Retain stored launch/owner fencing; timer restatement is neither a hook nor a new prompt.
    publish({
      ...row,
      hasExplicitPrompt: undefined,
      hookEventName: undefined,
      payload
    })
  }
}
