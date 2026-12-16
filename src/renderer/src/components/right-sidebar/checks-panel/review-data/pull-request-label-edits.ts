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
  // Bumped per name on every user change, so a Retry never overrides a newer choice.
  private generations = new Map<string, number>()

  constructor(
    confirmed: readonly string[],
    private deps: {
      scoped: boolean
      write: (delta: LabelDelta) => Promise<void>
      schedule: (run: () => void, ms: number) => () => void
      /** Hands the new view over, so the owner keeps it in React state. */
      onChange: (view: string[]) => void
      onSaved: (confirmed: string[]) => void
      onFailed: (retry: () => void, failure: { message: string | null; errorCode?: string }) => void
      /** Current access; a Retry offered earlier does nothing once editing is no longer allowed. */
      canRetry?: () => boolean
    }
  ) {
    this.confirmed = [...confirmed]
  }

  /** The owner's latest reply handlers; writes in flight report to whichever is current. */
  setHandlers(handlers: Pick<typeof this.deps, 'onSaved' | 'onFailed' | 'canRetry'>): void {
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
    this.deps.onChange(this.view())
  }

  toggle(name: string): void {
    if (this.disposed) {
      return
    }
    this.setIntent(name, !this.view().includes(name))
    // A new change restarts the pause; an earlier deferred flush must not send it early.
    this.flushWhenSettled = false
    this.cancelIdle?.()
    this.cancelIdle = this.deps.schedule(() => this.flush(), LABEL_SAVE_IDLE_MS)
    this.deps.onChange(this.view())
  }

  private setIntent(name: string, on: boolean): void {
    this.draft.set(name, on)
    this.generations.set(name, (this.generations.get(name) ?? 0) + 1)
    const scope = on && this.deps.scoped ? gitLabLabelScope(name) : null
    if (scope) {
      // Picking a different value of a scope replaces the old one in the same save.
      for (const other of this.view()) {
        if (other !== name && gitLabLabelScope(other) === scope) {
          this.draft.set(other, false)
          this.generations.set(other, (this.generations.get(other) ?? 0) + 1)
        }
      }
    }
  }

  /** StrictMode and remounts reuse the instance; mounting again makes it live. */
  mount(): void {
    this.disposed = false
  }

  /** Closing the picker (or leaving the page) saves at once. */
  close(): void {
    this.flush()
  }

  flush(): void {
    if (this.disposed) {
      return
    }
    this.cancelIdle?.()
    this.cancelIdle = null
    if (this.sending) {
      this.flushWhenSettled = true
      return
    }
    const delta = deltaOf(apply(this.confirmed, null), this.draft)
    this.draft = new Map()
    if (!delta.add.length && !delta.remove.length) {
      this.deps.onChange(this.view())
      return
    }
    const sending: Intent = new Map([
      ...delta.add.map((n) => [n, true] as const),
      ...delta.remove.map((n) => [n, false] as const)
    ])
    this.sending = sending
    const sentGenerations = new Map([...sending.keys()].map((n) => [n, this.generations.get(n)]))
    this.deps.onChange(this.view())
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
      (error: unknown) => {
        if (this.disposed) {
          return this.sendLeftover(this.confirmed)
        }
        this.sending = null
        this.deps.onFailed(() => this.retry(sending, sentGenerations), {
          message: error instanceof Error ? error.message : null,
          errorCode:
            error &&
            typeof error === 'object' &&
            typeof Reflect.get(error, 'errorCode') === 'string'
              ? String(Reflect.get(error, 'errorCode'))
              : undefined
        })
        this.settle()
      }
    )
  }

  /** Re-applies only the failed changes that still differ from what is shown, then saves once. */
  private retry(failed: Intent, sent: Map<string, number | undefined>): void {
    if (this.disposed || this.deps.canRetry?.() === false) {
      return
    }
    const shown = new Set(this.view())
    for (const [name, on] of failed) {
      if (shown.has(name) !== on && this.generations.get(name) === sent.get(name)) {
        this.setIntent(name, on)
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
    this.deps.onChange(this.view())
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
