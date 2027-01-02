import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export type PropertyChanges<T> = { add: T[]; remove: T[] }

/** A pick settles its item and, when turned on, its slot; or every item where only one can be on. */
type PropertyChange<T> = { item: T; on: boolean; pick: string[] }
type PropertyChangeMap<T> = ReadonlyMap<string, PropertyChange<T>>

/** How one kind of property, such as labels or reviewers, turns on and off. */
export type PropertyRules<T> = {
  keyOf: (item: T) => string
  isOn: (item: T) => boolean
  /** Shared by items that replace each other when turned on; its own key otherwise. */
  slotOf?: (item: T) => string
  /** The item once turned on or off; null when it leaves the review. */
  turn: (item: T, on: boolean) => T | null
  /** By review, while on screen, unsaved or newer than the last read, so two rows never write at once. */
  inUse: Map<string, PullRequestPropertyEdits<T>>
}

type PropertyEditsSnapshot<T> = {
  /** What to show: the saved items with the unsaved picks on top. */
  items: readonly T[]
  saving: boolean
}

/** The newest pick for each item and slot of each review. A Retry can be clicked long after, so it checks this. */
const newestPicks = new Map<string, string[]>()

export type PropertyEditsOwner<T> = {
  save: (changes: PropertyChanges<T>) => Promise<void>
  onSaved: (items: T[]) => void
  /** The picks are already taken back. `retry` is null when newer picks replaced all of them. */
  onFailed: (failure: unknown, retry: (() => void) | null) => void
}

/** A save the provider refused, with its code so the message can be worded for it. */
export class PropertySaveError extends Error {
  readonly errorCode: string | undefined

  constructor(failure: { error: string; errorCode?: unknown }) {
    super(codeHostErrorText(failure))
    this.errorCode = typeof failure.errorCode === 'string' ? failure.errorCode : undefined
  }
}

/** The review's edits still in use, or new ones that start from `saved`. */
export function propertyEditsFor<T>(
  reviewKey: string,
  saved: readonly T[],
  rules: PropertyRules<T>,
  owner: PropertyEditsOwner<T>
): PullRequestPropertyEdits<T> {
  const edits =
    rules.inUse.get(reviewKey) ?? new PullRequestPropertyEdits(reviewKey, saved, rules, owner)
  // Kept from the start: the sidebar and a tab can both open the review in one render.
  rules.inUse.set(reviewKey, edits)
  return edits
}

/**
 * One review's edits to its labels or reviewers. A pick saves at once; picks made during a save go
 * together in the next one, so writes never race. Outlives the row, so leaving never drops a pick.
 */
class PullRequestPropertyEdits<T> {
  private sending: PropertyChangeMap<T> = new Map()
  private waiting: PropertyChangeMap<T> = new Map()
  /** Items whose failed save may have landed after all. Only a new read or a save can tell. */
  private readonly unsure = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private snapshot: PropertyEditsSnapshot<T>
  /** The last read, plus the saves that landed since. */
  private saved: readonly T[]

  constructor(
    private readonly reviewKey: string,
    private loaded: readonly T[],
    private readonly rules: PropertyRules<T>,
    private owner: PropertyEditsOwner<T>
  ) {
    this.saved = loaded
    this.snapshot = { items: loaded, saving: false }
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
  rebase(loaded: readonly T[]): void {
    // A row that returns can bring the same read again, which knows nothing of saves since.
    if (loaded === this.loaded) {
      return
    }
    this.loaded = loaded
    this.saved = loaded
    this.unsure.clear()
    this.publish()
  }

  /** `only` turns every other item off in the same save. */
  toggle(item: T, only = false): void {
    const { keyOf, isOn, slotOf = keyOf } = this.rules
    const key = keyOf(item)
    const current = this.snapshot.items
    const on = !current.some((other) => keyOf(other) === key && isOn(other))
    const settles = only ? [null] : on ? [key, slotOf(item)] : [key]
    const pick = settles.map((slot) => JSON.stringify([this.reviewKey, slot]))
    pick.forEach((slot) => newestPicks.set(slot, pick))
    // Includes saved items a save under way is turning off, in case it is refused.
    const others = only && on ? [...this.saved, ...current].filter(isOn) : []
    this.waiting = new Map([
      ...this.waiting,
      ...others.map((other) => [keyOf(other), { item: other, on: false, pick }] as const),
      [key, { item, on, pick }]
    ])
    this.sendNext()
  }

  /** Sends refused picks again, except those a newer pick has replaced. */
  private resend(refused: PropertyChangeMap<T>): void {
    const isNewest = (pick: string[]): boolean => pick.every((key) => newestPicks.get(key) === pick)
    const newest = [...refused].filter(([, { pick }]) => isNewest(pick))
    this.waiting = new Map([...this.waiting, ...newest])
    this.sendNext()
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
    const outcome = await this.owner.save({ add: turned(true), remove: turned(false) }).then(
      () => null,
      (failure: unknown) => ({ failure })
    )
    this.sending = new Map()
    changes.forEach((_, key) => (outcome ? this.unsure.add(key) : this.unsure.delete(key)))
    if (!outcome) {
      this.saved = this.apply(this.saved, changes)
      this.owner.onSaved([...this.saved])
    } else {
      const refused = new Map([...changes].filter(([key]) => !this.waiting.has(key)))
      // By then another row may have taken over this review's edits.
      const retry = (): void => (this.rules.inUse.get(this.reviewKey) ?? this).resend(refused)
      this.owner.onFailed(outcome.failure, refused.size > 0 ? retry : null)
    }
    this.sendNext()
  }

  private keepWhileInUse(): void {
    const { inUse } = this.rules
    const newerThanRead = this.saved !== this.loaded
    if (this.listeners.size + this.sending.size + this.waiting.size > 0 || newerThanRead) {
      inUse.set(this.reviewKey, this)
    } else if (inUse.get(this.reviewKey) === this) {
      inUse.delete(this.reviewKey)
    }
  }

  private publish(): void {
    this.keepWhileInUse()
    this.snapshot = {
      items: this.apply(this.apply(this.saved, this.sending), this.waiting),
      saving: this.sending.size > 0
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

  /** Changes that `items` doesn't already reflect, or might not. */
  private missingFrom(items: readonly T[], changes: PropertyChangeMap<T>): PropertyChangeMap<T> {
    const on = new Set(items.filter(this.rules.isOn).map(this.rules.keyOf))
    return new Map(
      [...changes].filter(([key, change]) => this.unsure.has(key) || on.has(key) !== change.on)
    )
  }
}
