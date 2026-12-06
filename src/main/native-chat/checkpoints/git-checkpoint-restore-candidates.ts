import type { CheckpointCoreAttributesResult } from './git-checkpoint-core-attributes'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  collectNestedGitAttributesPaths,
  filterNonLfsCheckpointPaths,
  isGitAttributesPath,
  isSafeGitFilterName,
  readFilterAttributeValues
} from './git-checkpoint-lfs-filters'
import {
  classifyCheckpointEntryMode,
  findGitLfsPointerBlobOids
} from './git-checkpoint-lfs-pointer'
import type { LiveGitAttributesTracker } from './git-checkpoint-live-attributes'
import {
  listManualSparseSkipWorktreeEntries,
  type DiffFileEntry
} from './git-checkpoint-restore-inspect'

/** Exclude tracked restore candidates whose checkpoint blob is a Git LFS pointer so unsmudged pointers are never written to disk. */
export async function filterNonLfsPointerRestoreCandidates(input: {
  topTarget: CheckpointGitTarget
  diffEntries: readonly DiffFileEntry[]
  manualEntries: readonly DiffFileEntry[]
  exemptPaths: ReadonlySet<string>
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

  const detectedPointerPaths: string[] = []
  const seenDetected = new Set<string>()
  const keep = (entry: DiffFileEntry) => {
    if (
      isExempt(entry.relFromTop) ||
      classifyCheckpointEntryMode(entry.srcMode) === 'skip' ||
      !entry.expectedBlobOid ||
      !pointerOids.has(entry.expectedBlobOid)
    ) {
      return true
    }
    if (!seenDetected.has(entry.relFromTop)) {
      seenDetected.add(entry.relFromTop)
      detectedPointerPaths.push(entry.relFromTop)
    }
    return false
  }

  return {
    diffEntries: input.diffEntries.filter(keep),
    manualEntries: input.manualEntries.filter(keep),
    detectedPointerPaths
  }
}

/** Re-filter tracked and sparse restore candidates against checkpoint attributes after fallback LFS filters are discovered. */
export async function filterRestoreCandidatesByCheckpointAttributes(input: {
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

/** Filter tracked diff and sparse manual candidates by checkpoint attributes and checkpoint LFS-pointer blobs. */
export async function selectNonLfsRestoreCandidates(input: {
  target: CheckpointGitTarget
  topTarget: CheckpointGitTarget
  rawEntries: readonly DiffFileEntry[]
  sparseCheckout: boolean
  wslDistro: string | undefined
  lfsFilters: readonly string[]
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
    lfsFilters: input.lfsFilters,
    scratchEnv: input.scratchEnv,
    checkpointCoreAttrs: input.checkpointCoreAttrs
  })
  let detectedPointerPaths: string[] = []
  if (diffEntries.length > 0 || manualEntries.length > 0) {
    const filtered = await filterNonLfsPointerRestoreCandidates({
      topTarget: input.topTarget,
      diffEntries,
      manualEntries,
      exemptPaths: input.checkpointCoreAttrs.exemptPaths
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

/** Select non-LFS restore candidates and lazily promote fallback LFS guards if uninstalled pointer blobs are detected. */
export async function resolveRestoreCandidatesWithFallbackLfs(input: {
  target: CheckpointGitTarget
  topTarget: CheckpointGitTarget
  commitOid: string
  rawEntries: readonly DiffFileEntry[]
  sparseCheckout: boolean
  wslDistro: string | undefined
  lfsFilters: readonly string[]
  configuredNonLfsFilters: ReadonlySet<string>
  scratchEnv: NodeJS.ProcessEnv
  liveAttrsTracker: LiveGitAttributesTracker
  checkpointCoreAttrs: CheckpointCoreAttributesResult
}): Promise<{
  lfsFilters: readonly string[]
  diffEntries: DiffFileEntry[]
  manualEntries: DiffFileEntry[]
}> {
  const { diffEntries, manualEntries, detectedPointerPaths } =
    await selectNonLfsRestoreCandidates(input)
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
    configuredNonLfsFilters: input.configuredNonLfsFilters
  })
  const nextFilters = [...new Set([...input.lfsFilters, 'lfs', ...inferredFilters])]
  if (
    nextFilters.length === input.lfsFilters.length ||
    (diffEntries.length === 0 && manualEntries.length === 0)
  ) {
    return { lfsFilters: nextFilters, diffEntries, manualEntries }
  }
  const refiltered = await filterRestoreCandidatesByCheckpointAttributes({
    topTarget: input.topTarget,
    diffEntries,
    manualEntries,
    lfsFilters: nextFilters,
    scratchEnv: input.scratchEnv,
    checkpointCoreAttrs
  })
  return { lfsFilters: nextFilters, ...refiltered }
}
