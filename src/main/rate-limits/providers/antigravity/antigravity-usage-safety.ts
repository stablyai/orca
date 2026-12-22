// Unsupported /usage spends quota; latch each runtime for the process lifetime.
const unsupportedUsageRuntimes = new Set<string>()

export function isAntigravityUsageRuntimeUnsupported(runtimeKey: string): boolean {
  return unsupportedUsageRuntimes.has(runtimeKey)
}

export function markAntigravityUsageRuntimeUnsupported(runtimeKey: string): void {
  unsupportedUsageRuntimes.add(runtimeKey)
}
