import type { CheckpointCoreAttributesResult } from './git-checkpoint-core-attributes'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  collectNestedGitAttributesPaths,
  filterNonLfsCheckpointPaths,
  isGitAttributesPath,
  isSafeGitFilterName,
  readFilterAttributeValues,
  type LfsFilterConfig
} from './git-checkpoint-lfs-filters'
import {
  classifyCheckpointEntryMode,
  findGitLfsPointerBlobOids,
  worktreeHoldsNoLfsPayload
} from './git-checkpoint-lfs-pointer'
import type { LiveGitAttributesTracker } from './git-checkpoint-live-attributes'
import {
  listManualSparseSkipWorktreeEntries,
  type DiffFileEntry
} from './git-checkpoint-restore-inspect'

const WORKTREE_PROBE_CONCURRENCY = 32

/**
 * Exclude tracked restore candidates whose checkpoint blob is a Git LFS pointer so unsmudged pointers never overwrite payloads.
 * With `noLfsFilterConfigured`, Git itself checks pointers out as text, so only pointers that would overwrite non-pointer files are withheld.
 */
export async function filterNonLfsPointerRestoreCandidates(input: {
  topTarget: CheckpointGitTarget
  diffEntries: readonly DiffFileEntry[]
  manualEntries: readonly DiffFileEntry[]
  exemptPaths: ReadonlySet<string>
  noLfsFilterConfigured?: { wslDistro: string | undefined }
}): Promise<{
  diffEntries: DiffFileEntry[]
  manualEntries: DiffFileEntry[]
  detectedPointerPaths: string[]
}> {
  const isExempt = (relPath: string) =>
    isGitAttributesPath(relPath) || input.exemptPaths.has(relPath)
  const candidateOids: string[] = []
  const collectCandidates = (entries: readonly DiffFileEntry[], label: string) => {
    for (const entry of entries) {
      if (isExempt(entry.relFromTop)) {
        continue
      }
      if (classifyCheckpointEntryMode(entry.srcMode) === 'skip') {
        continue
      }
      if (!entry.expectedBlobOid) {
        throw new Error(
          `Cannot inspect checkpoint blob OID for ${label} restore candidate "${entry.relFromTop}".`
        )
      }
      candidateOids.push(entry.expectedBlobOid)
    }
  }
  collectCandidates(input.diffEntries, 'tracked')
  collectCandidates(input.manualEntries, 'sparse')

  if (candidateOids.length === 0) {
    return {
      diffEntries: [...input.diffEntries],
      manualEntries: [...input.manualEntries],
      detectedPointerPaths: []
    }
  }

  const pointerOids = await findGitLfsPointerBlobOids(input.topTarget, candidateOids)
  if (pointerOids.size === 0) {
    return {
      diffEntries: [...input.diffEntries],
      manualEntries: [...input.manualEntries],
      detectedPointerPaths: []
    }
  }

  const isPointerCandidate = (entry: DiffFileEntry) =>
    !isExempt(entry.relFromTop) &&
    classifyCheckpointEntryMode(entry.srcMode) !== 'skip' &&
    entry.expectedBlobOid !== undefined &&
    pointerOids.has(entry.expectedBlobOid)
  const restorablePointerPaths = new Set<string>()
  if (input.noLfsFilterConfigured) {
    const { wslDistro } = input.noLfsFilterConfigured
    const pointerPaths = [
      ...new Set(
        [...input.diffEntries, ...input.manualEntries]
          .filter(isPointerCandidate)
          .map((entry) => entry.relFromTop)
      )
    ]
    for (let start = 0; start < pointerPaths.length; start += WORKTREE_PROBE_CONCURRENCY) {
      const chunk = pointerPaths.slice(start, start + WORKTREE_PROBE_CONCURRENCY)
      const restorable = await Promise.all(
        chunk.map((relPath) => worktreeHoldsNoLfsPayload(input.topTarget.cwd, relPath, wslDistro))
      )
      for (const [i, relPath] of chunk.entries()) {
        if (restorable[i]) {
          restorablePointerPaths.add(relPath)
        }
      }
    }
  }

  const detectedPointerPaths: string[] = []
  const seenDetected = new Set<string>()
  // Every pointer candidate is uninstalled-LFS evidence for untracked/colliding protection, even when its own rewrite is safe.
  const keep = (entry: DiffFileEntry) => {
    if (!isPointerCandidate(entry)) {
      return true
    }
    if (!seenDetected.has(entry.relFromTop)) {
      seenDetected.add(entry.relFromTop)
      detectedPointerPaths.push(entry.relFromTop)
    }
    return restorablePointerPaths.has(entry.relFromTop)
  }

  return {
    diffEntries: input.diffEntries.filter(keep),
    manualEntries: input.manualEntries.filter(keep),
    detectedPointerPaths
  }
}

async function filterRestoreCandidatesByCheckpointAttributes(input: {
  topTarget: CheckpointGitTarget
  diffEntries: readonly DiffFileEntry[]
  manualEntries: readonly DiffFileEntry[]
  lfsFilters: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
  checkpointCoreAttrs: { gitArgs: readonly string[]; exemptPaths: ReadonlySet<string> }
}): Promise<{ diffEntries: DiffFileEntry[]; manualEntries: DiffFileEntry[] }> {
  const [nonLfsDiffPaths, nonLfsManualPaths] = await Promise.all([
    filterNonLfsCheckpointPaths(
      input.topTarget,
      input.diffEntries.map((entry) => entry.relFromTop),
      input.lfsFilters,
      input.scratchEnv,
      input.checkpointCoreAttrs.gitArgs,
      input.checkpointCoreAttrs.exemptPaths
    ),
    filterNonLfsCheckpointPaths(
      input.topTarget,
      input.manualEntries.map((entry) => entry.relFromTop),
      input.lfsFilters,
      input.scratchEnv,
      input.checkpointCoreAttrs.gitArgs,
      input.checkpointCoreAttrs.exemptPaths
    )
  ])
  const diffSet = new Set(nonLfsDiffPaths)
  const manualSet = new Set(nonLfsManualPaths)
  return {
    diffEntries: input.diffEntries.filter((entry) => diffSet.has(entry.relFromTop)),
    manualEntries: input.manualEntries.filter((entry) => manualSet.has(entry.relFromTop))
  }
}

/**
 * Filter tracked diff and sparse manual candidates by configured LFS filter attributes and checkpoint LFS-pointer blobs.
 * Fallback (unconfigured) LFS names are not applied here: a checkpoint captured without a filter holds raw payloads that must rewind.
 */
export async function selectNonLfsRestoreCandidates(input: {
  target: CheckpointGitTarget
  topTarget: CheckpointGitTarget
  rawEntries: readonly DiffFileEntry[]
  sparseCheckout: boolean
  wslDistro: string | undefined
  configuredLfsFilters: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
  checkpointCoreAttrs: { gitArgs: readonly string[]; exemptPaths: ReadonlySet<string> }
}): Promise<{
  diffEntries: DiffFileEntry[]
  manualEntries: DiffFileEntry[]
  detectedPointerPaths: string[]
}> {
  const rawManualEntries =
    input.sparseCheckout && !input.wslDistro
      ? await listManualSparseSkipWorktreeEntries(input.target, input.scratchEnv)
      : []
  let { diffEntries, manualEntries } = await filterRestoreCandidatesByCheckpointAttributes({
    topTarget: input.topTarget,
    diffEntries: input.rawEntries,
    manualEntries: rawManualEntries,
    lfsFilters: input.configuredLfsFilters,
    scratchEnv: input.scratchEnv,
    checkpointCoreAttrs: input.checkpointCoreAttrs
  })
  let detectedPointerPaths: string[] = []
  if (diffEntries.length > 0 || manualEntries.length > 0) {
    const filtered = await filterNonLfsPointerRestoreCandidates({
      topTarget: input.topTarget,
      diffEntries,
      manualEntries,
      exemptPaths: input.checkpointCoreAttrs.exemptPaths,
      ...(input.configuredLfsFilters.length === 0
        ? { noLfsFilterConfigured: { wslDistro: input.wslDistro } }
        : {})
    })
    diffEntries = filtered.diffEntries
    manualEntries = filtered.manualEntries
    detectedPointerPaths = filtered.detectedPointerPaths
  }
  return { diffEntries, manualEntries, detectedPointerPaths }
}

async function inferUnconfiguredLfsFilterNames(input: {
  topTarget: CheckpointGitTarget
  pointerPaths: readonly string[]
  scratchEnv: NodeJS.ProcessEnv
  checkpointCoreAttrsGitArgs: readonly string[]
  liveAttrsEnv?: NodeJS.ProcessEnv
  liveAttrsGitArgs?: readonly string[]
  syncLiveAttributes?: (attrPaths: readonly string[]) => Promise<void>
  configuredNonLfsFilters: ReadonlySet<string>
}): Promise<string[]> {
  if (input.liveAttrsEnv && input.syncLiveAttributes) {
    const nestedAttrs = collectNestedGitAttributesPaths(input.pointerPaths)
    if (nestedAttrs.length > 0) {
      await input.syncLiveAttributes(nestedAttrs)
    }
  }
  const batches = await Promise.all([
    readFilterAttributeValues(input.topTarget, input.pointerPaths, {
      cached: true,
      env: input.scratchEnv
    }),
    input.checkpointCoreAttrsGitArgs.length > 0
      ? readFilterAttributeValues(input.topTarget, input.pointerPaths, {
          cached: true,
          env: input.scratchEnv,
          gitArgs: input.checkpointCoreAttrsGitArgs
        })
      : Promise.resolve([]),
    readFilterAttributeValues(input.topTarget, input.pointerPaths, { env: input.scratchEnv }),
    input.liveAttrsEnv
      ? readFilterAttributeValues(input.topTarget, input.pointerPaths, {
          cached: true,
          env: input.liveAttrsEnv,
          ...(input.liveAttrsGitArgs?.length ? { gitArgs: input.liveAttrsGitArgs } : {})
        })
      : Promise.resolve([])
  ])
  const inferred = new Set<string>()
  for (const batch of batches) {
    for (const { value } of batch) {
      if (
        value &&
        value !== 'unspecified' &&
        value !== 'unset' &&
        value !== 'set' &&
        isSafeGitFilterName(value) &&
        !input.configuredNonLfsFilters.has(value)
      ) {
        inferred.add(value)
      }
    }
  }
  return [...inferred]
}

/** Select non-LFS restore candidates and lazily promote untracked/colliding-path LFS protection if uninstalled pointer blobs are detected. */
export async function resolveRestoreCandidatesWithFallbackLfs(input: {
  target: CheckpointGitTarget
  topTarget: CheckpointGitTarget
  commitOid: string
  rawEntries: readonly DiffFileEntry[]
  sparseCheckout: boolean
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  lfsFilterConfig: LfsFilterConfig
  scratchEnv: NodeJS.ProcessEnv
  liveAttrsTracker: LiveGitAttributesTracker
  checkpointCoreAttrs: CheckpointCoreAttributesResult
}): Promise<{
  lfsFilters: readonly string[]
  diffEntries: DiffFileEntry[]
  manualEntries: DiffFileEntry[]
}> {
  const { diffEntries, manualEntries, detectedPointerPaths } = await selectNonLfsRestoreCandidates({
    ...input,
    configuredLfsFilters: input.lfsFilterConfig.lfsFilters
  })
  if (detectedPointerPaths.length === 0) {
    return { lfsFilters: input.lfsFilters, diffEntries, manualEntries }
  }
  let checkpointCoreAttrs = input.checkpointCoreAttrs
  if (input.lfsFilters.length === 0) {
    await input.liveAttrsTracker.seedFromLiveIndex({ enableLfs: true })
    checkpointCoreAttrs = await input.liveAttrsTracker.getCheckpointCoreAttributes(input.commitOid)
  }
  const inferredFilters = await inferUnconfiguredLfsFilterNames({
    topTarget: input.topTarget,
    pointerPaths: detectedPointerPaths,
    scratchEnv: input.scratchEnv,
    checkpointCoreAttrsGitArgs: checkpointCoreAttrs.gitArgs,
    liveAttrsEnv: input.liveAttrsTracker.getEnv(),
    liveAttrsGitArgs: input.liveAttrsTracker.getGitArgs(),
    syncLiveAttributes: input.liveAttrsTracker.syncPathsFromTop,
    configuredNonLfsFilters: input.lfsFilterConfig.nonLfsFilters
  })
  return {
    lfsFilters: [...new Set([...input.lfsFilters, 'lfs', ...inferredFilters])],
    diffEntries,
    manualEntries
  }
}
