import type { TaskRepo } from '../../../../src/shared/work-items/task-repo-selection'

export type RecordedHostedSnapshotAction = 'keep' | 'invalidate' | 'reset'

export type HostedRepoIdLookup = {
  byId: ReadonlyMap<string, readonly unknown[]>
}

function hasAnyRepoId(index: HostedRepoIdLookup, selectedRepoIds: ReadonlySet<string>): boolean {
  for (const id of selectedRepoIds) {
    if (index.byId.has(id)) {
      return true
    }
  }
  return false
}

/** True when a previously cached signature included at least one repo no longer in the next signature. */
export function hasDroppedHostedRepo(previousSignature: string, nextSignature: string): boolean {
  if (!previousSignature || previousSignature === nextSignature) {
    return false
  }
  const nextSet = new Set(nextSignature ? nextSignature.split('\n') : [])
  return previousSignature.split('\n').some((key) => !nextSet.has(key))
}

function recordedContainsSelectedRepo(
  recordedSignature: string,
  selectedRepoIds: ReadonlySet<string>
): boolean {
  return recordedSignature.split('\n').some((entry) => {
    const sep = entry.indexOf('\0')
    return selectedRepoIds.has(sep === -1 ? entry : entry.slice(sep + 1))
  })
}

/** True when `recordedSignature` holds an explicitly selected repo that is currently absent from `index`. */
export function isWideningFromRecordedSelectionWithIndex(
  recordedSignature: string,
  index: HostedRepoIdLookup,
  selectedRepoIds: ReadonlySet<string>
): boolean {
  if (selectedRepoIds.size === 0 || !recordedSignature || hasAnyRepoId(index, selectedRepoIds)) {
    return false
  }
  return recordedContainsSelectedRepo(recordedSignature, selectedRepoIds)
}

/** True when `recordedSignature` holds an explicitly selected repo that is currently absent from `repos`. */
export function isWideningFromRecordedSelection(
  recordedSignature: string,
  repos: readonly TaskRepo[],
  selectedRepoIds: ReadonlySet<string>
): boolean {
  if (
    selectedRepoIds.size === 0 ||
    !recordedSignature ||
    repos.some((repo) => repo.kind !== 'folder' && selectedRepoIds.has(repo.id))
  ) {
    return false
  }
  return recordedContainsSelectedRepo(recordedSignature, selectedRepoIds)
}

type ParsedHostedSignature = {
  entries: readonly string[]
  entrySet: ReadonlySet<string>
  getRepoIdSet: () => ReadonlySet<string>
}

function parseHostedSignature(signature: string): ParsedHostedSignature {
  const entries = signature ? signature.split('\n') : []
  const entrySet = new Set(entries)
  let repoIdSet: Set<string> | undefined
  return {
    entries,
    entrySet,
    getRepoIdSet: () => {
      if (!repoIdSet) {
        repoIdSet = new Set<string>()
        for (const entry of entries) {
          const sep = entry.indexOf('\0')
          repoIdSet.add(sep === -1 ? entry : entry.slice(sep + 1))
        }
      }
      return repoIdSet
    }
  }
}

export type RecordedHostedRepoClassifier = {
  hasDropped: (previousSignature: string, nextSignature: string) => boolean
  classify: (args: {
    recorded: string
    selectedRepoIds: ReadonlySet<string>
    nextSignature: string
    /** When provided, must uniquely identify `(selectedRepoIds, nextSignature)` for this classifier's lifetime. */
    cacheKey?: string
  }) => RecordedHostedSnapshotAction
}

/** Memoizes parsed signatures and drop/classification results across a diff pass so L lists x P repos stays O(P + L). */
export function createRecordedHostedRepoClassifier(
  getIndex: () => HostedRepoIdLookup
): RecordedHostedRepoClassifier {
  const parsedSignatures = new Map<string, ParsedHostedSignature>()
  const getParsed = (signature: string): ParsedHostedSignature => {
    let parsed = parsedSignatures.get(signature)
    if (!parsed) {
      parsed = parseHostedSignature(signature)
      parsedSignatures.set(signature, parsed)
    }
    return parsed
  }
  const droppedCache = new Map<string, Map<string, boolean>>()
  const hasDropped = (previousSignature: string, nextSignature: string): boolean => {
    if (!previousSignature || previousSignature === nextSignature) {
      return false
    }
    let byNext = droppedCache.get(previousSignature)
    if (byNext?.has(nextSignature)) {
      return byNext.get(nextSignature)!
    }
    const nextSet = getParsed(nextSignature).entrySet
    const dropped = getParsed(previousSignature).entries.some((key) => !nextSet.has(key))
    if (!byNext) {
      byNext = new Map<string, boolean>()
      droppedCache.set(previousSignature, byNext)
    }
    byNext.set(nextSignature, dropped)
    return dropped
  }
  const classifyCache = new Map<string, Map<string, RecordedHostedSnapshotAction>>()
  const classify = (args: {
    recorded: string
    selectedRepoIds: ReadonlySet<string>
    nextSignature: string
    cacheKey?: string
  }): RecordedHostedSnapshotAction => {
    const { recorded, selectedRepoIds, nextSignature, cacheKey } = args
    if (recorded === nextSignature) {
      return 'keep'
    }
    if (cacheKey !== undefined) {
      const cached = classifyCache.get(cacheKey)?.get(recorded)
      if (cached !== undefined) {
        return cached
      }
    }
    const index = getIndex()
    const currentlyWidened = selectedRepoIds.size > 0 && !hasAnyRepoId(index, selectedRepoIds)
    let action: RecordedHostedSnapshotAction
    if (currentlyWidened) {
      let containsSelected = false
      if (recorded) {
        const recordedIds = getParsed(recorded).getRepoIdSet()
        for (const id of selectedRepoIds) {
          if (recordedIds.has(id)) {
            containsSelected = true
            break
          }
        }
      }
      action = containsSelected ? 'keep' : hasDropped(recorded, nextSignature) ? 'reset' : 'keep'
    } else {
      action = hasDropped(recorded, nextSignature) ? 'reset' : 'invalidate'
    }
    if (cacheKey !== undefined) {
      let byRecorded = classifyCache.get(cacheKey)
      if (!byRecorded) {
        byRecorded = new Map<string, RecordedHostedSnapshotAction>()
        classifyCache.set(cacheKey, byRecorded)
      }
      byRecorded.set(recorded, action)
    }
    return action
  }
  return { hasDropped, classify }
}

/** Classifies whether a cached snapshot with a recorded source signature should stay, invalidate, or reset. */
export function classifyRecordedHostedRepoChange(args: {
  recorded: string
  nextIndex: HostedRepoIdLookup
  selectedRepoIds: ReadonlySet<string>
  nextSignature: string
}): RecordedHostedSnapshotAction {
  const { recorded, nextIndex, selectedRepoIds, nextSignature } = args
  if (recorded === nextSignature) {
    return 'keep'
  }
  if (isWideningFromRecordedSelectionWithIndex(recorded, nextIndex, selectedRepoIds)) {
    return 'keep'
  }
  if (hasDroppedHostedRepo(recorded, nextSignature)) {
    return 'reset'
  }
  const currentlyWidened = selectedRepoIds.size > 0 && !hasAnyRepoId(nextIndex, selectedRepoIds)
  return currentlyWidened ? 'keep' : 'invalidate'
}
