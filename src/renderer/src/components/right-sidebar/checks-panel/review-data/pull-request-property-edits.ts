export type PropertyChanges<T> = { add: T[]; remove: T[] }

type PropertyChange<T> = { item: T; on: boolean }
type PropertyChangeMap<T> = ReadonlyMap<string, PropertyChange<T>>

/** How one kind of property, such as labels or reviewers, turns on and off. */
export type PropertyRules<T> = {
  keyOf: (item: T) => string
  isOn: (item: T) => boolean
  /** The item once turned on or off; null when it leaves the review. */
  turn: (item: T, on: boolean) => T | null
  /** Edits on screen, unsaved or refused, by review, so a returning row never starts a second writer. */
  inUse: Map<string, PullRequestPropertyEdits<T>>
}

type PropertyEditsSnapshot<T> = {
  /** What to show: the saved items with the unsaved picks on top. */
  items: readonly T[]
  saving: boolean
  /** Why the last save failed; its picks wait for `retry`. */
  error: string | null
}

export type PropertyEditsOwner<T> = {
  save: (changes: PropertyChanges<T>) => Promise<void>
  onSaved: (items: T[]) => void
  onFailed: (error: string, shown: boolean) => void
  errorText: (failure: unknown) => string
}

/** The review's edits still in use, or new ones that start from `saved`. */
export function propertyEditsFor<T>(
  reviewKey: string,
  saved: readonly T[],
  rules: PropertyRules<T>,
  owner: PropertyEditsOwner<T>
): PullRequestPropertyEdits<T> {
  return rules.inUse.get(reviewKey) ?? new PullRequestPropertyEdits(reviewKey, saved, rules, owner)
}

/**
 * One review's edits to its labels or reviewers. A pick saves at once; picks made during a save go
 * together in the next one, so writes never race. Outlives the row, so leaving never drops a pick.
 */
class PullRequestPropertyEdits<T> {
  private sending: PropertyChangeMap<T> = new Map()
  private waiting: PropertyChangeMap<T> = new Map()
  private failed: PropertyChangeMap<T> = new Map()
  private error: string | null = null
  private readonly listeners = new Set<() => void>()
  private snapshot: PropertyEditsSnapshot<T>

  constructor(
    private readonly reviewKey: string,
    private saved: readonly T[],
    private readonly rules: PropertyRules<T>,
    private owner: PropertyEditsOwner<T>
  ) {
    this.snapshot = { items: saved, saving: false, error: null }
  }

  readonly getSnapshot = (): PropertyEditsSnapshot<T> => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.keepWhileInUse()
    return () => {
      this.listeners.delete(listener)
      this.keepWhileInUse()
    }
  }

  /** Later saves report to the row now on screen. */
  setOwner(owner: PropertyEditsOwner<T>): void {
    this.owner = owner
  }

  /** A newer read from the provider; unsaved picks stay on top of it. */
  rebase(saved: readonly T[]): void {
    this.saved = saved
    // A save reported as failed can still have landed.
    this.setFailed(this.missingFrom(saved, this.failed), this.error)
    this.publish()
  }

  /** `only` turns every other item off in the same save, and forgets refused picks. */
  toggle(item: T, only = false): void {
    const { keyOf, isOn } = this.rules
    const key = keyOf(item)
    const current = this.snapshot.items
    const on = !current.some((other) => keyOf(other) === key && isOn(other))
    // Includes saved items a save under way is turning off, in case it is refused.
    const others = only && on ? [...this.saved, ...current].filter(isOn) : []
    this.waiting = new Map([
      ...this.waiting,
      ...others.map((other) => [keyOf(other), { item: other, on: false }] as const),
      [key, { item, on }]
    ])
    this.setFailed(only ? new Map() : this.failed, this.error)
    this.sendNext()
  }

  retry(): void {
    this.waiting = new Map([...this.failed, ...this.waiting])
    this.setFailed(new Map(), null)
    this.sendNext()
  }

  /** A newer pick for the same item replaces the failed one. */
  private setFailed(failed: PropertyChangeMap<T>, error: string | null): void {
    this.failed = new Map([...failed].filter(([key]) => !this.waiting.has(key)))
    this.error = this.failed.size > 0 ? error : null
  }

  private sendNext(): void {
    if (this.sending.size === 0) {
      this.sending = this.missingFrom(this.saved, this.waiting)
      this.waiting = new Map()
      if (this.sending.size > 0) {
        void this.send(this.sending)
      }
    }
    this.publish()
  }

  private async send(changes: PropertyChangeMap<T>): Promise<void> {
    const turned = (on: boolean): T[] =>
      [...changes.values()].filter((change) => change.on === on).map(({ item }) => item)
    let error: string | null = null
    try {
      await this.owner.save({ add: turned(true), remove: turned(false) })
    } catch (failure) {
      error = this.owner.errorText(failure)
    }
    this.sending = new Map()
    if (error === null) {
      this.saved = this.apply(this.saved, changes)
      this.owner.onSaved([...this.saved])
    } else {
      this.setFailed(new Map([...this.failed, ...changes]), error)
      this.owner.onFailed(error, this.listeners.size > 0)
    }
    this.sendNext()
  }

  private keepWhileInUse(): void {
    const { inUse } = this.rules
    if (this.listeners.size + this.sending.size + this.waiting.size + this.failed.size > 0) {
      inUse.set(this.reviewKey, this)
    } else if (inUse.get(this.reviewKey) === this) {
      inUse.delete(this.reviewKey)
    }
  }

  private publish(): void {
    this.keepWhileInUse()
    this.snapshot = {
      items: this.apply(this.apply(this.saved, this.sending), this.waiting),
      saving: this.sending.size > 0,
      error: this.error
    }
    this.listeners.forEach((listener) => listener())
  }

  private apply(items: readonly T[], changes: PropertyChangeMap<T>): T[] {
    const { keyOf, turn } = this.rules
    const next = new Map<string, T | null>(items.map((item) => [keyOf(item), item]))
    for (const [key, { item, on }] of changes) {
      next.set(key, turn(next.get(key) ?? item, on))
    }
    return [...next.values()].filter((item) => item !== null)
  }

  /** Changes that `items` doesn't already reflect. */
  private missingFrom(items: readonly T[], changes: PropertyChangeMap<T>): PropertyChangeMap<T> {
    const on = new Set(items.filter(this.rules.isOn).map(this.rules.keyOf))
    return new Map([...changes].filter(([key, change]) => on.has(key) !== change.on))
  }
}
