import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type ExecutionHostFacts = {
  executionHostId?: ExecutionHostId
  hostPlatform?: NodeJS.Platform
}

/** The machine that runs the pane's process, as far as the host has told. */
export class ExecutionHost {
  private hostId: ExecutionHostId | null
  private hostPlatform: NodeJS.Platform | null = null
  private readonly listeners = new Set<() => void>()

  constructor(hostId: ExecutionHostId | null) {
    this.hostId = hostId
  }

  get id(): ExecutionHostId | null {
    return this.hostId
  }

  get platform(): NodeJS.Platform | null {
    return this.hostPlatform
  }

  /** Older hosts omit these facts, so a missing one keeps what is already known. */
  learn(facts: ExecutionHostFacts): void {
    const previousId = this.hostId
    this.hostId = facts.executionHostId ?? this.hostId
    this.hostPlatform = facts.hostPlatform ?? this.hostPlatform
    if (this.hostId !== previousId) {
      for (const listener of this.listeners) {
        listener()
      }
    }
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
