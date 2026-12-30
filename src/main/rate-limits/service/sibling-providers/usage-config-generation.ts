/** Moves on whenever a provider's credentials change, so readings taken under the old ones are dropped. */
export class UsageConfigGeneration {
  current = 0
  lastConfigHash = ''

  invalidate(): void {
    this.current += 1
  }

  /** Returns whether this config differs from the last one a cycle used. */
  advance(configHash: string): boolean {
    if (configHash === this.lastConfigHash) {
      return false
    }
    this.lastConfigHash = configHash
    this.current += 1
    return true
  }
}
