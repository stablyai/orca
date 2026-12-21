import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

const epochs = new Map<string, number>()
const changing = new Map<string, number>()
export function codexAuthEpochForHome(home: string | null | undefined): number {
  return home ? (epochs.get(normalizeRuntimePathForComparison(home)) ?? 0) : 0
}
export function advanceCodexAuthEpochForHome(home: string): void {
  epochs.set(normalizeRuntimePathForComparison(home), codexAuthEpochForHome(home) + 1)
}

export function codexAuthIdentityCurrent(home: string, epoch: number): boolean {
  return (
    !changing.has(normalizeRuntimePathForComparison(home)) && codexAuthEpochForHome(home) === epoch
  )
}
// Invalidate old captures and captures made while replacement was in progress.
export async function replaceCodexAuth<T>(home: string, replace: () => Promise<T>): Promise<T> {
  const key = normalizeRuntimePathForComparison(home)
  advanceCodexAuthEpochForHome(home)
  changing.set(key, (changing.get(key) ?? 0) + 1)
  try {
    return await replace()
  } finally {
    advanceCodexAuthEpochForHome(home)
    const remaining = changing.get(key)! - 1
    if (remaining) {
      changing.set(key, remaining)
    } else {
      changing.delete(key)
    }
  }
}
