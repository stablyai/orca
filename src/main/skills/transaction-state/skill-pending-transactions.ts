// Journals of every kind for one skill path, merged so startup replays them as one transaction.

import { wslStopWindowKey } from '../../wsl/discovery/wsl-distro-stop-window'

export type PendingTransaction = {
  canonicalPath: string
  journalKey: string
  install: boolean
  removal: boolean
  placement: boolean
  delete: boolean
}

export function pendingTransactions(
  installs: readonly { canonicalPath: string; journalKey: string }[],
  removals: readonly { canonicalPath: string; journalKey: string }[]
): PendingTransaction[] {
  const pending = new Map<string, PendingTransaction>()
  const add = (
    candidate: { canonicalPath: string; journalKey: string },
    kind: 'install' | 'removal'
  ): void => {
    const current = pending.get(candidate.canonicalPath) ?? {
      canonicalPath: candidate.canonicalPath,
      journalKey: candidate.journalKey,
      install: false,
      removal: false,
      placement: false,
      delete: false
    }
    current[kind] = true
    pending.set(candidate.canonicalPath, current)
  }
  removals.forEach((candidate) => add(candidate, 'removal'))
  installs.forEach((candidate) => add(candidate, 'install'))
  return [...pending.values()]
}

/** Merge shared-path journal kinds into the existing transaction rather than replaying them concurrently. */
export function mergeJournalCandidates(
  pending: PendingTransaction[],
  candidates: readonly { canonicalPath: string; journalKey: string }[],
  kind: 'placement' | 'delete'
): void {
  for (const candidate of candidates) {
    const current = pending.find((entry) => entry.canonicalPath === candidate.canonicalPath)
    if (current) {
      current[kind] = true
      continue
    }
    pending.push({
      ...candidate,
      install: false,
      removal: false,
      placement: false,
      delete: false,
      [kind]: true
    })
  }
}

/** The journals a stopped distro held back; its deferred replay recovers only these. */
export type SkillRecoveryScope = {
  extractionKeys: ReadonlySet<string>
  canonicalPaths: ReadonlySet<string>
}

/** Collects held-back journals per distro (any spelling), each distro's set becoming its replay's scope. */
export class DeferredSkillJournals {
  private readonly byDistro = new Map<
    string,
    { extractionKeys: Set<string>; canonicalPaths: Set<string> }
  >()

  add(distro: string, kind: keyof SkillRecoveryScope, key: string): void {
    // Same key as the deferral registry: one replay per distro, so another spelling must join this scope.
    const distroKey = wslStopWindowKey(distro)
    let scope = this.byDistro.get(distroKey)
    if (!scope) {
      scope = { extractionKeys: new Set(), canonicalPaths: new Set() }
      this.byDistro.set(distroKey, scope)
    }
    scope[kind].add(key)
  }

  entries(): IterableIterator<[string, SkillRecoveryScope]> {
    return this.byDistro.entries()
  }
}
