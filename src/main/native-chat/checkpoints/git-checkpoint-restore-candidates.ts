import type { CheckpointGitTarget } from './git-checkpoint-env'
import { filterNonLfsCheckpointPaths, isGitAttributesPath } from './git-checkpoint-lfs-filters'
import {
  classifyCheckpointEntryMode,
  findGitLfsPointerBlobOids
} from './git-checkpoint-lfs-pointer'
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
}): Promise<{ diffEntries: DiffFileEntry[]; manualEntries: DiffFileEntry[] }> {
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
      manualEntries: [...input.manualEntries]
    }
  }

  const pointerOids = await findGitLfsPointerBlobOids(input.topTarget, candidateOids)
  if (pointerOids.size === 0) {
    return {
      diffEntries: [...input.diffEntries],
      manualEntries: [...input.manualEntries]
    }
  }

  const keep = (entry: DiffFileEntry) =>
    isExempt(entry.relFromTop) ||
    classifyCheckpointEntryMode(entry.srcMode) === 'skip' ||
    !entry.expectedBlobOid ||
    !pointerOids.has(entry.expectedBlobOid)

  return {
    diffEntries: input.diffEntries.filter(keep),
    manualEntries: input.manualEntries.filter(keep)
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
}> {
  const nonLfsDiffPaths = new Set(
    await filterNonLfsCheckpointPaths(
      input.topTarget,
      input.rawEntries.map((entry) => entry.relFromTop),
      input.lfsFilters,
      input.scratchEnv,
      input.checkpointCoreAttrs.gitArgs,
      input.checkpointCoreAttrs.exemptPaths
    )
  )
  let diffEntries = input.rawEntries.filter((entry) => nonLfsDiffPaths.has(entry.relFromTop))
  let manualEntries: DiffFileEntry[] = []
  if (input.sparseCheckout && !input.wslDistro) {
    const rawManualEntries = await listManualSparseSkipWorktreeEntries(
      input.target,
      input.scratchEnv
    )
    const nonLfsManualPaths = new Set(
      await filterNonLfsCheckpointPaths(
        input.topTarget,
        rawManualEntries.map((entry) => entry.relFromTop),
        input.lfsFilters,
        input.scratchEnv,
        input.checkpointCoreAttrs.gitArgs,
        input.checkpointCoreAttrs.exemptPaths
      )
    )
    manualEntries = rawManualEntries.filter((entry) => nonLfsManualPaths.has(entry.relFromTop))
  }
  if (input.lfsFilters.length > 0 && (diffEntries.length > 0 || manualEntries.length > 0)) {
    const filtered = await filterNonLfsPointerRestoreCandidates({
      topTarget: input.topTarget,
      diffEntries,
      manualEntries,
      exemptPaths: input.checkpointCoreAttrs.exemptPaths
    })
    diffEntries = filtered.diffEntries
    manualEntries = filtered.manualEntries
  }
  return { diffEntries, manualEntries }
}
