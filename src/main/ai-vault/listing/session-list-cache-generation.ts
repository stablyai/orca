let generation = 0

export function aiVaultSessionListCacheGeneration(): number {
  return generation
}

export function advanceAiVaultSessionListCacheGeneration(): void {
  generation++
}
