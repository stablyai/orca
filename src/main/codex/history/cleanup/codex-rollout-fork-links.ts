import { readHistoryBase } from './codex-rollout-history-base-header'
import { lstatUnlessAbsent, pathCrossesIntoWsl } from './codex-rollout-path-probes'

export type DeletedForkRecord = { rolloutId: string; path: string }

/** Re-reads any deleted fork of a parent that reappeared on disk; true if restored or unreadable. */
export async function hasReturnedDeletedFork(
  forks: readonly DeletedForkRecord[],
  onSettled: (rolloutId: string, base: string | null) => void
): Promise<boolean> {
  for (const fork of forks) {
    // Opening a path through a link into WSL can start a distro: a fork there keeps its parent.
    if (await pathCrossesIntoWsl(fork.path)) {
      return true
    }
    const entry = await lstatUnlessAbsent(fork.path)
    if (entry === undefined) {
      return true
    }
    if (entry === null) {
      continue
    }
    // Back, it needs a header read in full: unlike a scan, no age lets an unreadable one pass.
    const header = await readHistoryBase(fork.path)
    if (header === 'vanished') {
      continue
    }
    if (typeof header !== 'object' || !header.settled) {
      return true
    }
    onSettled(fork.rolloutId, header.base)
  }
  return false
}

export type CodexRolloutForkLinks = {
  link(rolloutId: string, base: string | null): void
  isReferenced(rolloutId: string): boolean
  baseOf(rolloutId: string): string | null
  /** Drops a deleted rollout; returns the parent it was the last fork of, if any. */
  forget(rolloutId: string): string | null
}

/** Which rollouts read their history prefix from which: a parent is referenced while a fork names it. */
export function createCodexRolloutForkLinks(): CodexRolloutForkLinks {
  const childrenByBase = new Map<string, Set<string>>()
  const baseByChild = new Map<string, string>()
  return {
    link: (rolloutId, base) => {
      if (base === null || base === rolloutId) {
        return
      }
      baseByChild.set(rolloutId, base)
      const children = childrenByBase.get(base) ?? new Set<string>()
      children.add(rolloutId)
      childrenByBase.set(base, children)
    },
    isReferenced: (rolloutId) => (childrenByBase.get(rolloutId)?.size ?? 0) > 0,
    baseOf: (rolloutId) => baseByChild.get(rolloutId) ?? null,
    forget: (rolloutId) => {
      const base = baseByChild.get(rolloutId)
      if (!base) {
        return null
      }
      baseByChild.delete(rolloutId)
      const children = childrenByBase.get(base)
      children?.delete(rolloutId)
      return children?.size === 0 ? base : null
    }
  }
}
