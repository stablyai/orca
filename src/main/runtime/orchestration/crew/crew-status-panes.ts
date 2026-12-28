import type { CrewInvalidation, CrewRelevance } from './crew-changes'
import type { CrewReadDependencies } from './crew-read-dependencies'

type Statuses = CrewReadDependencies['statuses']

/** Past this many changed panes the next read projects every pane again. */
const PANE_CAP = 256
/** Evidence no change names can still move (a freshness-only clock refresh, a terminal that
 *  registered while unshown): every pane is projected again at least this often. */
const FULL_READ_EVERY_MS = 60_000

/** Panes whose hook status changed since a host read its statuses: the next status read projects
 *  those and the panes the crews show, not every pane in the fleet. */
export class CrewStatusPanes {
  private readonly panes = new Set<string>()
  /** Chats whose own status changed: the next read projects every pane only if a crew shows one. */
  private readonly sessions = new Set<string>()
  /** A change that named no pane, or moved evidence without a row change: the next read projects every pane. */
  private broad = false
  private fullAt = Number.NEGATIVE_INFINITY

  /** False for a change that only moved clocks: noted, and nothing to wake. */
  note(facets: CrewInvalidation): boolean {
    const clocksOnly = facets.size === 1 && facets.has('freshness')
    if ((!clocksOnly && !facets.has('status')) || this.broad) {
      return !clocksOnly
    }
    if (!facets.paneKeys && !facets.sessionIds) {
      this.broad = true
      return true
    }
    for (const pane of facets.paneKeys ?? []) {
      this.panes.add(pane)
    }
    for (const session of facets.sessionIds ?? []) {
      this.sessions.add(session)
    }
    this.broad = this.panes.size + this.sessions.size > PANE_CAP
    return !clocksOnly
  }

  /** `skipped`: a terminal identity write no crew showed, so held evidence may name a stale binding. */
  broaden(skipped: boolean): void {
    this.broad ||= skipped
  }

  /** After a status read; `full` when it read every pane, which restarts the full-read clock. */
  clear(full = true, now = Date.now()): void {
    this.panes.clear()
    this.sessions.clear()
    this.broad = false
    if (full) {
      this.fullAt = now
    }
  }

  /** The held statuses with the noted and shown panes' evidence read again, each pane in its old
   *  place (equal delivery times keep the first), and those panes' evidence before and after;
   *  every pane's when a change named none. */
  current(
    { statuses: held }: Pick<CrewReadDependencies, 'statuses'>,
    deps: CrewReadDependencies,
    shown: CrewRelevance | undefined,
    now = Date.now()
  ): { statuses: Statuses; before: Statuses; after: Statuses; full: boolean } {
    if (
      this.broad ||
      !shown ||
      !deps.statusesOfPanes ||
      now - this.fullAt >= FULL_READ_EVERY_MS ||
      [...this.sessions].some((session) => shown.sessions.has(session))
    ) {
      this.clear(true, now)
      const statuses = deps.statuses
      return { statuses, before: held, after: statuses, full: true }
    }
    // Shown panes too: a freshness-only refresh moves their clocks without naming them.
    const panes = new Set([...this.panes, ...shown.panes])
    for (const { activity, binding } of held) {
      if (
        shown.hasPane(activity.paneKey) ||
        (binding.kind !== 'unresolved' && shown.handles.has(binding.terminalHandle)) ||
        (binding.kind === 'worker' && shown.dispatches.has(binding.dispatchId))
      ) {
        panes.add(activity.paneKey)
      }
    }
    this.clear(false)
    const after = deps.statusesOfPanes(panes)
    const fresh = Map.groupBy(after, (status) => status.activity.paneKey)
    const statuses: Statuses[number][] = []
    const before: Statuses[number][] = []
    for (const status of held) {
      const pane = status.activity.paneKey
      if (!panes.has(pane)) {
        statuses.push(status)
        continue
      }
      before.push(status)
      if (fresh.has(pane)) {
        statuses.push(...fresh.get(pane)!)
        fresh.delete(pane)
      }
    }
    for (const added of fresh.values()) {
      statuses.push(...added)
    }
    return { statuses, before, after, full: false }
  }
}
