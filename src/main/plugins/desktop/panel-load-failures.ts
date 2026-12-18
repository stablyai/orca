type Failure = { key: string; revision: string; timer: NodeJS.Timeout }

// Navigation can fail before the worker receives the instance ID.
export class PanelLoadFailures {
  private readonly failures = new Map<string, Failure>()

  record(instanceId: string, key: string, revision: string): void {
    const timer = setTimeout(() => this.failures.delete(instanceId), 30_000)
    this.failures.set(instanceId, { key, revision, timer })
  }

  has(instanceId: string, key: string, revision: string): boolean {
    const failure = this.failures.get(instanceId)
    return failure?.key === key && failure.revision === revision
  }

  owners() {
    return this.failures.values()
  }

  clear(key?: string): void {
    for (const [id, failure] of this.failures) {
      if (key === undefined || failure.key === key) {
        clearTimeout(failure.timer)
        this.failures.delete(id)
      }
    }
  }
}
