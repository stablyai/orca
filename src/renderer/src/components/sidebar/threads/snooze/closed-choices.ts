import type { SavedThread } from '../thread-record'

// Merge similarly sized batches so an edit doesn't copy all earlier choices.
export class ClosedChoices {
  private readonly layers: ReadonlyMap<string, SavedThread>[]
  private readonly previous?: WeakRef<ClosedChoices>
  readonly changes: readonly SavedThread[]

  constructor(previous?: ClosedChoices, changes: SavedThread[] = []) {
    this.previous = previous && new WeakRef(previous)
    this.changes = changes
    const layers = previous?.layers.slice() ?? []
    const batch = new Map<string, SavedThread>()
    for (const row of changes) {
      batch.set(row.key, row)
    }
    while (layers.length && (layers.at(-1)?.size ?? Infinity) <= batch.size * 2) {
      layers.pop()?.forEach((row, key) => {
        if (!batch.has(key)) {
          batch.set(key, row)
        }
      })
    }
    if (batch.size) {
      layers.push(batch)
    }
    this.layers = layers
  }

  get(key: string): SavedThread | undefined {
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const row = this.layers[i].get(key)
      if (row) {
        return row
      }
    }
    return undefined
  }

  changesSince(previous: ClosedChoices): readonly SavedThread[] | undefined {
    return previous === this ? [] : this.previous?.deref() === previous ? this.changes : undefined
  }

  applyTo(rows: Map<string, SavedThread>): void {
    for (const layer of this.layers) {
      layer.forEach((row, key) => rows.set(key, row))
    }
  }
}

export const noClosedChoices = new ClosedChoices()

export function memoizeOpenProjection<T extends { visible: Set<string> }>(
  project: (choices: ClosedChoices, pendingSaves: ReadonlySet<string>) => T
) {
  let last: T | undefined
  let prior: ClosedChoices | undefined
  let pending: ReadonlySet<string> | undefined
  return (choices: ClosedChoices, saves: ReadonlySet<string>) => {
    const changes = prior && choices.changesSince(prior)
    const visible = last?.visible
    if (
      !last ||
      !visible ||
      !changes ||
      changes.some((row) => visible.has(row.key)) ||
      (pending !== saves &&
        [...(pending ?? []), ...saves].some(
          (key) => visible.has(key) && pending?.has(key) !== saves.has(key)
        ))
    ) {
      last = project(choices, saves)
    }
    prior = choices
    pending = saves
    return last
  }
}
