import type { CheckpointCoreAttributesResult } from './git-checkpoint-core-attributes'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import {
  filterNonLfsCheckpointPaths,
  isGitAttributesPath,
  type LfsFilterConfig
} from './git-checkpoint-lfs-filters'
import { inferUnconfiguredLfsFilterNames } from './git-checkpoint-lfs-filter-inference'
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
    filterNonLfsCheckpointPaths({
      topTarget: input.topTarget,
      paths: input.diffEntries.map((entry) => entry.relFromTop),
      lfsFilters: input.lfsFilters,
      scratchEnv: input.scratchEnv,
      extraGitArgs: input.checkpointCoreAttrs.gitArgs,
      exemptExtraPaths: input.checkpointCoreAttrs.exemptPaths
    }),
    filterNonLfsCheckpointPaths({
      topTarget: input.topTarget,
      paths: input.manualEntries.map((entry) => entry.relFromTop),
      lfsFilters: input.lfsFilters,
      scratchEnv: input.scratchEnv,
      extraGitArgs: input.checkpointCoreAttrs.gitArgs,
      exemptExtraPaths: input.checkpointCoreAttrs.exemptPaths
    })
  ])
  const diffSet = new Set(nonLfsDiffPaths)
  const manualSet = new Set(nonLfsManualPaths)
  return {
    diffEntries: input.diffEntries.filter((entry) => diffSet.has(entry.relFromTop)),
    manualEntries: input.manualEntries.filter((entry) => manualSet.has(entry.relFromTop))
  }
}

/** Filter tracked diff and sparse manual candidates by configured LFS filter attributes and checkpoint LFS-pointer blobs. */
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

/** Select non-LFS restore candidates, applying fallback (unconfigured) LFS filters from `.git/lfs` or detected pointer blobs. */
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
  let lfsFilters = input.lfsFilters
  let checkpointCoreAttrs = input.checkpointCoreAttrs
  if (detectedPointerPaths.length > 0) {
    if (input.lfsFilters.length === 0) {
      await input.liveAttrsTracker.seedFromLiveIndex({ enableLfs: true })
      checkpointCoreAttrs = await input.liveAttrsTracker.getCheckpointCoreAttributes(
        input.commitOid
      )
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
    lfsFilters = [...new Set([...input.lfsFilters, 'lfs', ...inferredFilters])]
  }
  const configured = new Set(input.lfsFilterConfig.lfsFilters)
  if (
    lfsFilters.every((name) => configured.has(name)) ||
    (diffEntries.length === 0 && manualEntries.length === 0)
  ) {
    return { lfsFilters, diffEntries, manualEntries }
  }
  // Capture may have skipped dirty paths under a since-removed filter, leaving a stale checkpoint blob that would overwrite
  // pre-checkpoint edits; only pointer rewrites onto absent or pointer-text paths (still listed here) stay safe.
  const refiltered = await filterRestoreCandidatesByCheckpointAttributes({
    topTarget: input.topTarget,
    diffEntries,
    manualEntries,
    lfsFilters,
    scratchEnv: input.scratchEnv,
    checkpointCoreAttrs
  })
  const keep = new Set([
    ...detectedPointerPaths,
    ...[...refiltered.diffEntries, ...refiltered.manualEntries].map((entry) => entry.relFromTop)
  ])
  return {
    lfsFilters,
    diffEntries: diffEntries.filter((entry) => keep.has(entry.relFromTop)),
    manualEntries: manualEntries.filter((entry) => keep.has(entry.relFromTop))
  }
}
