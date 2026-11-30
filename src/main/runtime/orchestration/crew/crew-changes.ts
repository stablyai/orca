/** `assignments`: scoped Dispatches' own rows changed (stage, liveness). */
export type CrewFacet =
  | 'topology'
  | 'assignments'
  | 'records'
  | 'status'
  | 'names'
  | 'traffic'
  | 'identity'
  | 'freshness'

export type CrewInvalidation = ReadonlySet<CrewFacet> & {
  readonly recordIds?: readonly string[]
  readonly trafficAddresses?: ReadonlySet<string>
  readonly paneKeys?: ReadonlySet<string>
  readonly sessionIds?: ReadonlySet<string>
  readonly dispatchIds?: ReadonlySet<string>
  readonly parties?: ReadonlySet<string>
}

type CrewScope = Pick<CrewInvalidation, 'paneKeys' | 'sessionIds' | 'dispatchIds' | 'parties'>

/** A change about the scoped panes, chats or dispatches alone. */
export function scopedCrewChange(facets: CrewFacet[], scope: CrewScope): CrewInvalidation {
  return Object.assign(new Set(facets), scope)
}

/** Invalidation is synchronous; the existing stream scheduler reads only after the commit. */
export class CrewChanges {
  /** Each listener, with whether it is idle: kept for a later read, with nobody reading now. */
  private readonly listeners = new Map<(facets: CrewInvalidation) => void, () => boolean>()

  subscribe = (listener: (facets: CrewInvalidation) => void): (() => void) =>
    this.subscribeWithIdle(listener, () => false)

  subscribeWithIdle = (
    listener: (facets: CrewInvalidation) => void,
    idle: () => boolean
  ): (() => void) => {
    this.listeners.set(listener, idle)
    return () => this.listeners.delete(listener)
  }

  hasListeners = (): boolean => this.listeners.size > 0

  /** Some listener reads now: worth comparing before notifying, rather than notifying broadly. */
  hasActiveListeners = (): boolean => [...this.listeners.values()].some((idle) => !idle())

  notify = (facets: CrewInvalidation = new Set(['topology'])): void => {
    for (const listener of Array.from(this.listeners.keys())) {
      if (!this.listeners.has(listener)) {
        continue
      }
      try {
        listener(facets)
      } catch (error) {
        console.warn('[orchestration] an orchestration change listener threw', error)
      }
    }
  }
}

export const sessionCrewChanges = new CrewChanges()
