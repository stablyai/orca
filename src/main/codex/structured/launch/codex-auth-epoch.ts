import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'

const epochs = new Map<string, number>()
export function codexAuthEpochForHome(home: string | null | undefined): number {
  return home ? (epochs.get(normalizeRuntimePathForComparison(home)) ?? 0) : 0
}
export function advanceCodexAuthEpochForHome(home: string): void {
  epochs.set(normalizeRuntimePathForComparison(home), codexAuthEpochForHome(home) + 1)
}
