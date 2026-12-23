import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { agentRowStateDecaysAfter } from '../../../../../shared/agent-status/presentation/agent-row-decay-state'
import { KeyedDeadlines } from '../../../../../shared/collections/keyed-deadlines'
import { freshActivityLiveAgentState } from './activity-event-state'

export function hasOwnEntry(record: Record<string, unknown> | undefined): boolean {
  for (const key in record) {
    if (Object.hasOwn(record, key)) {
      return true
    }
  }
  return false
}

export class ActivityFreshLiveIndex {
  private projection: AcceptedAgentStatuses['projection'] | null = null
  private cursor = 0
  private lastNow = 0
  private readonly freshKeys = new Set<string>()
  private readonly deadlines = new KeyedDeadlines()

  hasFresh(
    statuses: AcceptedAgentStatuses,
    unsupported: Readonly<Record<string, unknown>>,
    now: number
  ): boolean {
    return hasOwnEntry(unsupported) || this.sync(statuses, now)
  }

  // Seed from the shared build's raw slots, including panes with no tab and excluding stale PTY evidence.
  sync(
    statuses: AcceptedAgentStatuses,
    now: number,
    slots?: ReadonlyMap<string, { entry: AgentStatusEntry }>
  ): boolean {
    const journal = statuses.projection.paneChanges
    const cursor = journal.cursor()
    const published = statuses.replacementCount === 0 && statuses.refreshKeys.length === 0
    if (
      published &&
      this.projection === statuses.projection &&
      this.cursor === cursor &&
      now === this.lastNow
    ) {
      return this.freshKeys.size > 0
    }
    const delta =
      published && this.projection === statuses.projection && now >= this.lastNow
        ? journal.since(this.cursor)
        : null
    this.projection = null
    if (delta) {
      for (const key of this.deadlines.takeDue(now)) {
        this.freshKeys.delete(key)
      }
      for (const key of delta.dirty) {
        const entry = slots ? slots.get(key)?.entry : statuses.get(key)
        if (entry && freshActivityLiveAgentState(entry, now)) {
          this.freshKeys.add(key)
          this.deadlines.set(key, agentRowStateDecaysAfter(entry))
        } else {
          this.freshKeys.delete(key)
          this.deadlines.delete(key)
        }
      }
    } else {
      this.freshKeys.clear()
      this.deadlines.clear()
      const add = (entry: AgentStatusEntry, key: string) => {
        if (freshActivityLiveAgentState(entry, now)) {
          this.freshKeys.add(key)
          this.deadlines.set(key, agentRowStateDecaysAfter(entry))
        }
      }
      if (slots) {
        slots.forEach(({ entry }, key) => add(entry, key))
      } else {
        statuses.forEach(add)
      }
    }
    this.projection = published ? statuses.projection : null
    this.lastNow = now
    this.cursor = cursor
    return this.freshKeys.size > 0
  }
}
