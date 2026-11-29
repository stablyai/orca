import type { CrewInvalidation } from './crew-changes'
import type { CrewReadDependencies } from './crew-read-dependencies'

type Statuses = CrewReadDependencies['statuses']

/** Past this many changed panes the next read projects every pane again. */
const PANE_CAP = 256

/** Panes whose hook status changed since a host read its statuses: the next status read projects
 *  only those, not every pane in the fleet. */
export class CrewStatusPanes {
  private readonly panes = new Set<string>()
  /** A status change that named no pane: the next read projects every pane. */
  private broad = false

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

  clear(): void {
    this.panes.clear()
    this.broad = false
  }

  /** The held statuses with the noted panes' evidence read again, each pane in its old place
   *  (equal delivery times keep the first), and those panes; every pane's after a change that
   *  named none, with `panes` null. */
  current(
    held: Statuses,
    deps: CrewReadDependencies
  ): { statuses: Statuses; panes: ReadonlySet<string> | null } {
    const panes = new Set(this.panes)
    const broad = this.broad
    this.clear()
    if (broad || !deps.statusesOfPanes) {
      return { statuses: deps.statuses, panes: null }
    }
    if (panes.size === 0) {
      return { statuses: held, panes }
    }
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
