/** GitLab scoped labels: everything before the last "::", when both sides are non-empty. */
export function gitLabLabelScope(name: string): string | null {
  const at = name.lastIndexOf('::')
  return at > 0 && at < name.length - 2 ? name.slice(0, at) : null
}

export type LabelDelta = { add: string[]; remove: string[] }
type Intent = Map<string, boolean>

export const LABEL_SAVE_IDLE_MS = 500

/**
 * One review's label edits: toggles batch into a single add/remove write sent on close or after
 * an idle pause. Edits made while a write is out wait for it, then go in the next one. A refused
 * write drops only its own overlay and offers Retry; nothing is ever re-sent on its own.
 */
export class PullRequestLabelEdits {
  private confirmed: string[]
  private draft: Intent = new Map()
  private sending: Intent | null = null
  private cancelIdle: (() => void) | null = null
  private flushWhenSettled = false
  private disposed = false

  constructor(
    confirmed: readonly string[],
    private deps: {
      scoped: boolean
      write: (delta: LabelDelta) => Promise<void>
      schedule: (run: () => void, ms: number) => () => void
      onChange: () => void
      onSaved: (confirmed: string[]) => void
      onFailed: (retry: () => void) => void
    }
  ) {
    this.confirmed = [...confirmed]
  }

  /** The owner's latest reply handlers; writes in flight report to whichever is current. */
  setHandlers(handlers: Pick<typeof this.deps, 'onSaved' | 'onFailed'>): void {
    this.deps = { ...this.deps, ...handlers }
  }

  /** The labels to show: confirmed, then the write in flight, then the unsent draft. */
  view(): string[] {
    return apply(apply(this.confirmed, this.sending), this.draft)
  }

  isSaving(): boolean {
    return this.sending !== null
  }

  /** A fresher provider read replaces the base; overlays still apply on top of it. */
  rebase(confirmed: readonly string[]): void {
    this.confirmed = [...confirmed]
    this.deps.onChange()
  }

  toggle(name: string): void {
    const on = !this.view().includes(name)
    this.draft.set(name, on)
    const scope = on && this.deps.scoped ? gitLabLabelScope(name) : null
    if (scope) {
      // Picking a different value of a scope replaces the old one in the same save.
      for (const other of this.view()) {
        if (other !== name && gitLabLabelScope(other) === scope) {
          this.draft.set(other, false)
        }
      }
    }
    this.cancelIdle?.()
    this.cancelIdle = this.deps.schedule(() => this.flush(), LABEL_SAVE_IDLE_MS)
    this.deps.onChange()
  }

  /** Closing the picker (or leaving the page) saves at once. */
  close(): void {
    this.flush()
  }

  flush(): void {
    this.cancelIdle?.()
    this.cancelIdle = null
    if (this.sending) {
      this.flushWhenSettled = true
      return
    }
    const delta = deltaOf(apply(this.confirmed, null), this.draft)
    this.draft = new Map()
    if (!delta.add.length && !delta.remove.length) {
      this.deps.onChange()
      return
    }
    const sending: Intent = new Map([
      ...delta.add.map((n) => [n, true] as const),
      ...delta.remove.map((n) => [n, false] as const)
    ])
    this.sending = sending
    this.deps.onChange()
    void this.deps.write(delta).then(
      () => {
        if (this.disposed) {
          return this.sendLeftover(apply(this.confirmed, sending))
        }
        this.confirmed = apply(this.confirmed, sending)
        this.sending = null
        this.deps.onSaved([...this.confirmed])
        this.settle()
      },
      () => {
        if (this.disposed) {
          return this.sendLeftover(this.confirmed)
        }
        this.sending = null
        this.deps.onFailed(() => this.retry(sending))
        this.settle()
      }
    )
  }

  /** Re-applies only the failed changes that still differ from what is shown, then saves once. */
  private retry(failed: Intent): void {
    if (this.disposed) {
      return
    }
    const shown = new Set(this.view())
    for (const [name, on] of failed) {
      if (shown.has(name) !== on && !this.draft.has(name)) {
        this.draft.set(name, on)
      }
    }
    this.flush()
  }

  /** After leaving, edits made during the last write still reach this review, with no reply handling. */
  private sendLeftover(base: string[]): void {
    const delta = deltaOf(base, this.draft)
    this.draft = new Map()
    if (delta.add.length || delta.remove.length) {
      void this.deps.write(delta).catch(() => {})
    }
  }

  private settle(): void {
    this.deps.onChange()
    if (this.flushWhenSettled) {
      this.flushWhenSettled = false
      this.flush()
    }
  }

  /** The page is leaving: send what is pending to this review once, then ignore every reply. */
  dispose(): void {
    this.flush()
    this.disposed = true
  }
}

function apply(labels: readonly string[], intent: Intent | null): string[] {
  if (!intent?.size) {
    return [...labels]
  }
  const next = labels.filter((name) => intent.get(name) !== false)
  for (const [name, on] of intent) {
    if (on && !next.includes(name)) {
      next.push(name)
    }
  }
  return next
}

function deltaOf(base: readonly string[], intent: Intent): LabelDelta {
  const has = new Set(base)
  const add: string[] = []
  const remove: string[] = []
  for (const [name, on] of intent) {
    if (on && !has.has(name)) {
      add.push(name)
    } else if (!on && has.has(name)) {
      remove.push(name)
    }
  }
  return { add, remove }
}
