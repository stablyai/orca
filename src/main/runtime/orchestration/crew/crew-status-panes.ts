import { crewShownBindings, type CrewInvalidation, type CrewRelevance } from './crew-changes'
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
  /** A change that named no pane, or moved evidence without a row change: the next read projects every pane. */
  private broad = false
  private fullAt = Number.NEGATIVE_INFINITY

  note(facets: CrewInvalidation): void {
    if (!facets.has('status') || this.broad) {
      return
    }
    if (!facets.paneKeys || facets.sessionIds) {
      this.broad = true
      return
    }
    for (const pane of facets.paneKeys) {
      this.panes.add(pane)
    }
    this.broad = this.panes.size > PANE_CAP
  }

  /** `skipped`: a terminal identity write no crew showed, so held evidence may name a stale binding. */
  broaden(skipped: boolean): void {
    this.broad ||= skipped
  }

  /** After a read of every pane. */
  clear(now = Date.now()): void {
    this.panes.clear()
    this.broad = false
    this.fullAt = now
  }

  /** The held statuses with the noted panes' evidence read again, each pane in its old place
   *  (equal delivery times keep the first), and those panes; every pane's after a change that
   *  named none, with `panes` null. */
  current(
    { statuses: held }: Pick<CrewReadDependencies, 'statuses'>,
    deps: CrewReadDependencies,
    shown: CrewRelevance | undefined,
    now = Date.now()
  ): { statuses: Statuses; panes: ReadonlySet<string> | null } {
    if (this.broad || !shown || !deps.statusesOfPanes || now - this.fullAt >= FULL_READ_EVERY_MS) {
      this.clear(now)
      return { statuses: deps.statuses, panes: null }
    }
    // Shown panes too: a freshness-only refresh moves their clocks without naming them.
    const panes = new Set([...this.panes, ...shown.panes, ...crewShownBindings(held, shown).keys()])
    this.panes.clear()
    const fresh = Map.groupBy(deps.statusesOfPanes(panes), (status) => status.activity.paneKey)
    const statuses: Statuses[number][] = []
    for (const status of held) {
      const pane = status.activity.paneKey
      if (!panes.has(pane)) {
        statuses.push(status)
      } else if (fresh.has(pane)) {
        statuses.push(...fresh.get(pane)!)
        fresh.delete(pane)
      }
    }
    for (const added of fresh.values()) {
      statuses.push(...added)
    }
    return { statuses, panes }
  }
}
