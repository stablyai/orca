/** The running reads, so stopping the service can cancel them all. */
export class FetchCycles {
  private active = new Set<AbortController>()

  begin(): AbortController {
    const controller = new AbortController()
    this.active.add(controller)
    return controller
  }

  finish(controller: AbortController): void {
    this.active.delete(controller)
  }

  async run(fn: (signal: AbortSignal) => Promise<void>): Promise<AbortSignal> {
    const controller = this.begin()
    try {
      await fn(controller.signal)
      return controller.signal
    } finally {
      this.finish(controller)
    }
  }

  abortAll(): void {
    for (const controller of this.active) {
      controller.abort()
    }
    this.active.clear()
  }
}
