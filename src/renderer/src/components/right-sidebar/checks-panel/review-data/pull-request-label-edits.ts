import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'

export type LabelNameChanges = { add: string[]; remove: string[] }

type LabelChange = { label: HostedReviewLabel; on: boolean }
type LabelChanges = ReadonlyMap<string, LabelChange>

type LabelEditsSnapshot = {
  /** What to show: the saved labels with the unsaved picks on top. */
  labels: readonly HostedReviewLabel[]
  saving: boolean
  /** Why the last save failed; its picks wait for `retry`. */
  error: string | null
}

export type LabelEditsOwner = {
  save: (changes: LabelNameChanges) => Promise<void>
  onSaved: (labels: HostedReviewLabel[]) => void
  onFailed: (error: string, shown: boolean) => void
  errorText: (failure: unknown) => string
}

const NO_CHANGES: LabelChanges = new Map()

function applyChanges(
  labels: readonly HostedReviewLabel[],
  changes: LabelChanges
): HostedReviewLabel[] {
  const kept = labels.filter((label) => changes.get(label.name)?.on !== false)
  const added = [...changes.values()].filter(
    ({ label, on }) => on && !kept.some((other) => other.name === label.name)
  )
  return [...kept, ...added.map(({ label }) => label)]
}

/** Changes that `labels` doesn't already reflect. */
function changesMissingFrom(
  labels: readonly HostedReviewLabel[],
  changes: LabelChanges
): LabelChanges {
  const names = new Set(labels.map((label) => label.name))
  return new Map([...changes].filter(([name, change]) => names.has(name) !== change.on))
}

/** Two labels before the same `::`, such as `priority::low` and `priority::high`. */
export function hasGitLabScopeConflict(labels: readonly HostedReviewLabel[]): boolean {
  const scopes = labels.flatMap(({ name }) => {
    const end = name.lastIndexOf('::')
    return end > 0 ? [name.slice(0, end)] : []
  })
  return new Set(scopes).size < scopes.length
}

/** Edits on screen, unsaved or refused, by review, so a returning row never starts a second writer. */
const editsInUse = new Map<string, PullRequestLabelEdits>()

/** The review's edits still in use, or new ones that start from `saved`. */
export function pullRequestLabelEditsFor(
  reviewKey: string,
  saved: readonly HostedReviewLabel[],
  owner: LabelEditsOwner
): PullRequestLabelEdits {
  return editsInUse.get(reviewKey) ?? new PullRequestLabelEdits(reviewKey, saved, owner)
}

/**
 * One review's label edits. A pick saves at once; picks made during a save go together in the next
 * one, so writes never race. Outlives the row, so leaving the page never drops a pick.
 */
class PullRequestLabelEdits {
  private sending = NO_CHANGES
  private waiting = NO_CHANGES
  private failed = NO_CHANGES
  private error: string | null = null
  private readonly listeners = new Set<() => void>()
  private snapshot: LabelEditsSnapshot

  constructor(
    private readonly reviewKey: string,
    private saved: readonly HostedReviewLabel[],
    private owner: LabelEditsOwner
  ) {
    this.snapshot = { labels: saved, saving: false, error: null }
  }

  readonly getSnapshot = (): LabelEditsSnapshot => this.snapshot

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.keepWhileInUse()
    return () => {
      this.listeners.delete(listener)
      this.keepWhileInUse()
    }
  }

  /** Later saves report to the row now on screen. */
  setOwner(owner: LabelEditsOwner): void {
    this.owner = owner
  }

  /** A newer read from the provider; unsaved picks stay on top of it. */
  rebase(saved: readonly HostedReviewLabel[]): void {
    this.saved = saved
    // A save reported as failed can still have landed.
    this.setFailed(changesMissingFrom(saved, this.failed), this.error)
    this.publish()
  }

  toggle(label: HostedReviewLabel): void {
    const on = !this.snapshot.labels.some((other) => other.name === label.name)
    this.waiting = new Map(this.waiting).set(label.name, { label, on })
    this.setFailed(this.failed, this.error)
    this.sendNext()
  }

  retry(): void {
    this.waiting = new Map([...this.failed, ...this.waiting])
    this.setFailed(NO_CHANGES, null)
    this.sendNext()
  }

  /** A newer pick for the same label replaces the failed one. */
  private setFailed(failed: LabelChanges, error: string | null): void {
    this.failed = new Map([...failed].filter(([name]) => !this.waiting.has(name)))
    this.error = this.failed.size > 0 ? error : null
  }

  private sendNext(): void {
    if (this.sending.size === 0) {
      this.sending = changesMissingFrom(this.saved, this.waiting)
      this.waiting = NO_CHANGES
      if (this.sending.size > 0) {
        void this.send(this.sending)
      }
    }
    this.publish()
  }

  private async send(changes: LabelChanges): Promise<void> {
    const names = (on: boolean): string[] =>
      [...changes.values()].filter((change) => change.on === on).map(({ label }) => label.name)
    let error: string | null = null
    try {
      await this.owner.save({ add: names(true), remove: names(false) })
    } catch (failure) {
      error = this.owner.errorText(failure)
    }
    this.sending = NO_CHANGES
    if (error === null) {
      this.saved = applyChanges(this.saved, changes)
      this.owner.onSaved([...this.saved])
    } else {
      this.setFailed(new Map([...this.failed, ...changes]), error)
      this.owner.onFailed(error, this.listeners.size > 0)
    }
    this.sendNext()
  }

  private keepWhileInUse(): void {
    if (this.listeners.size + this.sending.size + this.waiting.size + this.failed.size > 0) {
      editsInUse.set(this.reviewKey, this)
    } else if (editsInUse.get(this.reviewKey) === this) {
      editsInUse.delete(this.reviewKey)
    }
  }

  private publish(): void {
    this.keepWhileInUse()
    this.snapshot = {
      labels: applyChanges(applyChanges(this.saved, this.sending), this.waiting),
      saving: this.sending.size > 0,
      error: this.error
    }
    this.listeners.forEach((listener) => listener())
  }
}
