// Transient facts attach to the first published binding and expire at rebind; pane keys are never reused.

/** A pane's terminal binding as published: its terminal and that terminal's bind generation. */
export function bindingOf(pane: { ptyId?: string; ptyGeneration?: number }): string {
  return `${pane.ptyId ?? ''}#${pane.ptyGeneration ?? ''}`
}

/** A bind the fact waits for: to `ptyId`, at a generation above `afterGeneration` when given. */
export type AwaitedBind = { ptyId: string; afterGeneration?: number }

function isAwaitedBind(binding: string, { ptyId, afterGeneration }: AwaitedBind): boolean {
  const prefix = `${ptyId}#`
  return (
    binding.startsWith(prefix) &&
    (afterGeneration === undefined || Number(binding.slice(prefix.length)) > afterGeneration)
  )
}

export class PaneLiveFacts<T> {
  private readonly byPaneKey = new Map<
    string,
    { fact: T; awaits?: AwaitedBind; binding?: string }
  >()

  constructor(private readonly changed: (paneKey: string) => void) {}

  /** With `awaits`, the fact shows only once the pane binds that terminal. */
  set(paneKey: string, fact: T, awaits?: AwaitedBind): void {
    this.byPaneKey.set(paneKey, { fact, ...(awaits ? { awaits } : {}) })
    this.changed(paneKey)
  }

  clear(paneKey: string): void {
    if (this.byPaneKey.delete(paneKey)) {
      this.changed(paneKey)
    }
  }

  /** The same terminal moved. Keep its original generation so a later rebind still expires the fact. */
  move(from: string, to: string, ptyId: string | null): void {
    const entry = this.byPaneKey.get(from)
    if (!entry || from === to) {
      return
    }
    const follows = ptyId && this.peekBoundTo(from, ptyId) !== null
    this.byPaneKey.delete(from)
    if (follows) {
      this.byPaneKey.set(to, entry)
      this.changed(to)
    }
    this.changed(from)
  }

  /** Forgets facts of closed panes. No pane publishes them, so nothing changed. */
  dropClosed(isClosed: (paneKey: string, ptyId: string) => boolean): void {
    for (const [paneKey, { awaits }] of this.byPaneKey) {
      if (awaits && isClosed(paneKey, awaits.ptyId)) {
        this.byPaneKey.delete(paneKey)
      }
    }
  }

  get size(): number {
    return this.byPaneKey.size
  }

  *entries(): IterableIterator<[string, T]> {
    for (const [paneKey, entry] of this.byPaneKey) {
      yield [paneKey, entry.fact]
    }
  }

  /** The fact as set, without pinning it to a binding (tests and logs). */
  peek(paneKey: string): T | null {
    return this.byPaneKey.get(paneKey)?.fact ?? null
  }

  /** The fact unless the pane has since bound a terminal other than the one it was published with. */
  peekBoundTo(paneKey: string, ptyId: string | undefined): T | null {
    const entry = this.byPaneKey.get(paneKey)
    if (!entry) {
      return null
    }
    const publishedPtyId =
      entry.binding?.slice(0, entry.binding.lastIndexOf('#')) ?? entry.awaits?.ptyId
    if (publishedPtyId !== undefined && publishedPtyId !== (ptyId ?? '')) {
      return null
    }
    return entry.fact
  }

  /** The fact while the pane keeps the binding it was first published with; a new bind ends it. */
  get(paneKey: string, binding: string): T | null {
    const entry = this.byPaneKey.get(paneKey)
    if (!entry) {
      return null
    }
    // The start's bind, including same-id respawn, may not have committed yet.
    if (entry.binding === undefined && entry.awaits && !isAwaitedBind(binding, entry.awaits)) {
      return null
    }
    entry.binding ??= binding
    if (entry.binding !== binding) {
      this.byPaneKey.delete(paneKey)
      return null
    }
    return entry.fact
  }
}
