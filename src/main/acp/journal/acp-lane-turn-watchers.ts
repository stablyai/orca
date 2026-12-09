export class AcpLaneTurnWatchers {
  private readonly watchers = new Set<(opened: boolean, turnId: string | null) => void>()
  private lastTurnId: string | null = null
  private closed = false

  constructor(private readonly openTurnId: () => string | null) {}

  onOpened(notify: () => void): void {
    this.watchers.add((opened) => {
      if (opened) {
        // A synchronous opening can precede the prompt write that owns it.
        queueMicrotask(notify)
      }
    })
  }

  onChange(listener: (turnId: string | null) => void): () => void {
    let last: string | null | undefined
    const check = (_opened: boolean, turnId: string | null): void => {
      if (turnId === last) {
        return
      }
      last = turnId
      listener(turnId)
    }
    this.watchers.add(check)
    check(false, this.closed ? null : this.openTurnId())
    return () => {
      this.watchers.delete(check)
    }
  }

  whenLeaves(turnId: string, signal?: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>()
    const check = (): void => {
      if (this.closed || signal?.aborted || this.openTurnId() !== turnId) {
        this.watchers.delete(check)
        signal?.removeEventListener('abort', check)
        resolve()
      }
    }
    this.watchers.add(check)
    signal?.addEventListener('abort', check, { once: true })
    check()
    return promise
  }

  notify(): void {
    if (this.watchers.size === 0) {
      return
    }
    const turnId = this.openTurnId()
    const opened = turnId !== null && turnId !== this.lastTurnId
    this.lastTurnId = turnId
    for (const check of this.watchers) {
      check(opened, turnId)
    }
  }

  close(): void {
    this.closed = true
    for (const check of this.watchers) {
      check(false, null)
    }
    this.watchers.clear()
  }
}
