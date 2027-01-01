import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { AGENT_STATUS_STALE_AFTER_MS } from '#shared/agent-status/contracts/agent-status-freshness'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { IncomingAgentHookEvent } from '../ingest/incoming-hook-event'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { EnrichedAgentHookEventPayload } from '../rows/status-row-types'
import type { ProgramStatusFacetStore } from './facet-store'
import { PaneTimers } from './pane-timers'

/** Claude's turn ends once every Stop hook returned, and any of them can block the end. Orca's own hook
 *  can report first, so its Stop waits here until the program no longer reports `working`. */
export class HeldClaudeStops {
  /** The delay only covers a final report that never arrives. */
  private readonly landings = new PaneTimers()

  constructor(
    private readonly facets: Pick<ProgramStatusFacetStore, 'reportsWorking'>,
    private readonly rows: Pick<HookStatusRows, 'get'>
  ) {}

  /** Settles an accepted hook against the pane's held Stop. `held`: the row stays as it is;
   *  `landed`: the held Stop just changed the row, which the hook must be applied to again. */
  follow(
    previous: EnrichedAgentHookEventPayload | undefined,
    event: AgentHookEventPayload,
    incoming: IncomingAgentHookEvent,
    /** Absent for what never waits: Orca's own restatements, replays and a Stop now landing. */
    apply: ((event: IncomingAgentHookEvent) => void) | undefined
  ): 'held' | 'landed' | undefined {
    const { paneKey, hookEventName, payload, toolAgentId } = event
    if (!apply) {
      return undefined
    }
    // Claude's prompt hook is async, so another hook of the next turn can arrive before it.
    if (event.opensTurn === true && this.land(paneKey)) {
      return 'landed'
    }
    if (this.runsStopHooks(previous, event)) {
      this.landings.defer(paneKey, AGENT_STATUS_STALE_AFTER_MS, (current) => {
        // A dismissed or cleared row must not come back for a turn that already ended.
        const row = this.rows.get(current)
        if (row && row.providerSessionOnly !== true) {
          const tabId = parsePaneKey(current)?.tabId ?? incoming.tabId
          apply({ ...incoming, paneKey: current, tabId })
        }
      })
      return 'held'
    }
    if (hookEventName === undefined || !this.landings.has(paneKey)) {
      return undefined
    }
    if (statusHarnessOf(payload) === 'claude') {
      // An agent run by a Stop hook reports its own tools, which only restate the ended turn.
      if (toolAgentId !== undefined && payload.state === 'done') {
        return 'held'
      }
      const endsTurn = hookEventName === 'Stop' || hookEventName === 'StopFailure'
      const continuesTurn = payload.state !== 'done' && hookEventName !== 'UserPromptSubmit'
      if (toolAgentId === undefined && (endsTurn || continuesTurn)) {
        this.landings.cancel(paneKey)
        return undefined
      }
    }
    return this.land(paneKey) ? 'landed' : undefined
  }

  /** Applies the pane's held Stop now; false when none waits or it did not land. */
  land(paneKey: string): boolean {
    const before = this.rows.get(paneKey)
    return this.landings.flush(paneKey) && this.rows.get(paneKey) !== before
  }

  landAll(): void {
    this.landings.flushAll()
  }

  forget(paneKey: string): void {
    this.landings.cancel(paneKey)
  }

  move(from: string, toPaneKey: string): void {
    this.landings.move(from, toPaneKey)
  }

  clear(): void {
    this.landings.clear()
  }

  private runsStopHooks(
    previous: EnrichedAgentHookEventPayload | undefined,
    { paneKey, hookEventName, payload, toolAgentId, isReplay }: AgentHookEventPayload
  ): boolean {
    return (
      hookEventName === 'Stop' &&
      toolAgentId === undefined &&
      isReplay !== true &&
      payload.agentType !== undefined &&
      statusHarnessOf(payload) === 'claude' &&
      payload.state === 'done' &&
      payload.mainAgent?.outcome !== 'cancellation' &&
      previous?.providerSessionOnly !== true &&
      previous?.payload.agentType === payload.agentType &&
      previous.payload.state === 'working' &&
      this.facets.reportsWorking(paneKey, payload.agentType)
    )
  }
}
