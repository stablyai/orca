type InFlight = { id: number; name: string; edit: number }

/** The Name field's saves: one in flight at a time is the field's, settled by its own request. */
export class CustomAcpAgentNameSaves {
  private edits = 0
  private nextId = 0
  private inFlight: InFlight | null = null

  constructor(
    private readonly deps: {
      save: (name: string) => Promise<unknown>
      /** The submitted name the field keeps showing until its save settles; null when none. */
      show: (name: string | null) => void
      /** A failed save gives the field back its text, unless the user typed since. */
      restore: (name: string) => void
      failed: (error: unknown) => void
    }
  ) {}

  /** Each keystroke or cancel, so a late failure never restores text over a newer one. */
  edited(): void {
    this.edits += 1
  }

  commit(name: string | undefined, saved: string): void {
    if (name === undefined) {
      return
    }
    const current = this.inFlight
    if (name === (current?.name ?? saved)) {
      // The save in flight already publishes this text, so it stands for this edit too.
      if (current) {
        current.edit = this.edits
      }
      return
    }
    const request: InFlight = { id: ++this.nextId, name, edit: this.edits }
    this.inFlight = request
    this.deps.show(name)
    void this.deps.save(name).then(
      () => this.settle(request),
      (error: unknown) => {
        const restore = this.inFlight?.id === request.id && request.edit === this.edits
        this.settle(request)
        if (restore) {
          this.deps.restore(name)
        }
        this.deps.failed(error)
      }
    )
  }

  private settle(request: InFlight): void {
    if (this.inFlight?.id === request.id) {
      this.inFlight = null
      this.deps.show(null)
    }
  }
}
