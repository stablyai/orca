import { lstat, readlink } from 'node:fs/promises'
import {
  inspectSymlinkChain,
  isAbsentFsError,
  MAX_SYMLINK_EXPANSIONS,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import {
  assertNotInExtraWorktree,
  buildEscapedHostPath,
  isAbsoluteSymlinkTarget,
  isIgnoredInWorktree,
  lookupCommitTreeEntry,
  lookupCommitTreeEntryCaseInsensitive,
  readCommitSymlinkTarget,
  readRepoIgnoreCase,
  splitRelativeSymlinkTarget,
  type CommitTreeEntry
} from './git-checkpoint-commit-attributes-io'
import {
  copyBoundedCoreAttributes,
  writeCommitAttributesBlob
} from './git-checkpoint-core-attributes-snapshot'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { resolveContainedHostTarget, toHostFsPath } from './git-checkpoint-path-containment'

export type CheckpointCoreAttributesResult = {
  gitArgs: readonly string[]
  exemptPaths: ReadonlySet<string>
}

/** Resolve extra `-c core.attributesFile=...` to union into checkpoint-side tracked filtering so reverse transitions cannot overwrite LFS payloads while never loosening live LFS protection. */
export async function prepareCheckpointCoreAttributesArgs(input: {
  topTarget: CheckpointGitTarget
  commitOid: string
  coreAttrsEntrySegments: readonly string[] | null
  worktreeRoot: WorktreeRootBounds | null
  extraWorktreeRoots?: readonly WorktreeRootBounds[]
  inExtraWorktree: boolean
  longPaths: readonly string[]
  wslDistro: string | undefined
  checkpointCoreAttrsPath: string
  liveAttrsGitArgs: readonly string[]
}): Promise<CheckpointCoreAttributesResult> {
  const exemptPaths = new Set<string>()
  const fallbackResult = (): CheckpointCoreAttributesResult => ({
    gitArgs: input.inExtraWorktree ? input.liveAttrsGitArgs : [],
    exemptPaths
  })
  const checkpointArgResult = (): CheckpointCoreAttributesResult => ({
    gitArgs: ['-c', `core.attributesFile=${input.checkpointCoreAttrsPath}`],
    exemptPaths
  })
  if (!input.coreAttrsEntrySegments || input.coreAttrsEntrySegments.length === 0) {
    return fallbackResult()
  }
  const ownRoot = input.worktreeRoot
  if (!ownRoot) {
    throw new Error(
      'Cannot restore checkpoint: missing worktree root bounds for historical core.attributesFile.'
    )
  }
  const allRoots: WorktreeRootBounds[] = [ownRoot, ...(input.extraWorktreeRoots ?? [])]
  const canTryCaseInsensitive =
    process.platform === 'darwin' || (process.platform === 'win32' && !input.wslDistro)
  let ignoreCase: boolean | null = null
  const isRepoCaseInsensitive = async (): Promise<boolean> => {
    if (!canTryCaseInsensitive) {
      return false
    }
    if (ignoreCase === null) {
      ignoreCase = await readRepoIgnoreCase(input.topTarget)
    }
    return ignoreCase
  }

  let resolved: string[] = []
  let pending: string[] = [...input.coreAttrsEntrySegments]
  let expansions = 0
  let hostReentries = 0
  const missingTreePaths = new Set<string>()

  const escapeToHost = async (
    hostTarget: string
  ): Promise<CheckpointCoreAttributesResult | null> => {
    const chain = await inspectSymlinkChain(hostTarget, input.wslDistro, {
      entryRoot: ownRoot,
      stopAtEntryRoot: true,
      maxExpansions: MAX_SYMLINK_EXPANSIONS - expansions
    })
    expansions += chain.expansions
    assertNotInExtraWorktree(
      ownRoot,
      allRoots,
      chain.stoppedAtEntryRoot ? chain.symlinkHops : [...chain.symlinkHops, chain.finalPath]
    )
    if (chain.stoppedAtEntryRoot && chain.entrySegments) {
      hostReentries++
      if (hostReentries > MAX_SYMLINK_EXPANSIONS) {
        throw new Error(
          'Cannot restore checkpoint: too many symbolic links resolving historical core.attributesFile.'
        )
      }
      resolved = []
      pending = chain.entrySegments
      return null
    }
    const copied = await copyBoundedCoreAttributes(
      chain.exists ? chain.finalPath : hostTarget,
      toHostFsPath(input.checkpointCoreAttrsPath, input.wslDistro)
    )
    return copied ? checkpointArgResult() : fallbackResult()
  }

  const expandSymlinkTarget = async (
    rawTarget: string,
    labelPath: string,
    parentSegments: string[],
    trailingPending: string[]
  ): Promise<CheckpointCoreAttributesResult | null> => {
    expansions++
    if (expansions > MAX_SYMLINK_EXPANSIONS) {
      throw new Error(
        `Cannot restore checkpoint: too many symbolic links resolving historical core.attributesFile "${labelPath}".`
      )
    }
    if (!rawTarget) {
      return fallbackResult()
    }
    if (isAbsoluteSymlinkTarget(rawTarget, input.wslDistro)) {
      return escapeToHost(
        buildEscapedHostPath({
          ownRoot,
          wslDistro: input.wslDistro,
          absoluteTarget: rawTarget,
          relativeSegments: trailingPending
        })
      )
    }
    resolved = parentSegments
    pending = [...splitRelativeSymlinkTarget(rawTarget, input.wslDistro), ...trailingPending]
    return null
  }

  const stepMissingTreeEntry = async (
    segment: string,
    stepPath: string
  ): Promise<CheckpointCoreAttributesResult | null> => {
    // Probe check-ignore to fail closed on symlink-swapped ignored dirs, but still inspect disk when not currently ignored because `.gitignore` may have been edited after capture.
    const ignored = await isIgnoredInWorktree(input.topTarget, stepPath)
    if (!ignored && pending.length > 0) {
      await isIgnoredInWorktree(
        input.topTarget,
        pending.some((seg) => seg === '.' || seg === '..')
          ? `${stepPath}/`
          : [...resolved, segment, ...pending].join('/')
      )
    }
    const hostTarget = resolveContainedHostTarget(ownRoot.realTopLevel, stepPath, input.wslDistro)
    if (!hostTarget) {
      throw new Error(
        `Cannot restore checkpoint: unsafe or out-of-workspace historical core.attributesFile path "${stepPath}".`
      )
    }
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(hostTarget.hostPath)
    } catch (error) {
      if (isAbsentFsError(error)) {
        return fallbackResult()
      }
      throw error
    }
    if (info.isSymbolicLink()) {
      const rawTarget = await readlink(hostTarget.hostPath)
      return expandSymlinkTarget(rawTarget, stepPath, [...resolved], [...pending])
    }
    if (info.isDirectory()) {
      if (pending.length === 0) {
        return fallbackResult()
      }
      resolved.push(segment)
      return null
    }
    if (pending.length > 0) {
      return fallbackResult()
    }
    const copied = await copyBoundedCoreAttributes(
      hostTarget.hostPath,
      toHostFsPath(input.checkpointCoreAttrsPath, input.wslDistro)
    )
    return copied ? checkpointArgResult() : fallbackResult()
  }

  const handleTreeEntry = async (
    entry: CommitTreeEntry,
    parentSegments: string[],
    trailingPending: string[],
    allowTreeStep: boolean
  ): Promise<CheckpointCoreAttributesResult | null> => {
    if (entry.mode === '160000') {
      throw new Error(
        'Cannot restore checkpoint: historical core.attributesFile traverses a submodule boundary.'
      )
    }
    if (entry.mode === '120000' && entry.type === 'blob') {
      exemptPaths.add(entry.path)
      const rawTarget = await readCommitSymlinkTarget(input.topTarget, entry, input.wslDistro)
      return expandSymlinkTarget(rawTarget, entry.path, parentSegments, trailingPending)
    }
    if (allowTreeStep && entry.mode === '040000' && entry.type === 'tree') {
      resolved.push(entry.path.slice(entry.path.lastIndexOf('/') + 1))
      return null
    }
    if (
      trailingPending.length === 0 &&
      (entry.mode === '100644' || entry.mode === '100755') &&
      entry.type === 'blob'
    ) {
      return writeCommitAttributesBlob({
        topTarget: input.topTarget,
        entry,
        wslDistro: input.wslDistro,
        checkpointCoreAttrsPath: input.checkpointCoreAttrsPath,
        exemptPaths
      })
    }
    return fallbackResult()
  }

  while (pending.length > 0) {
    const canTryDirect =
      !pending.some((seg) => seg === '.' || seg === '..') &&
      !(resolved.length === 0 && pending[0]?.toLowerCase() === '.git')
    if (canTryDirect) {
      const fullPath = [...resolved, ...pending].join('/')
      if (!missingTreePaths.has(fullPath)) {
        const direct = await lookupCommitTreeEntry(
          input.topTarget,
          input.commitOid,
          input.longPaths,
          fullPath
        )
        if (direct) {
          const done = await handleTreeEntry(
            direct,
            [...resolved, ...pending.slice(0, -1)],
            [],
            false
          )
          if (done) {
            return done
          }
          continue
        }
        missingTreePaths.add(fullPath)
      }
    }

    const segment = pending.shift()!
    if (segment === '.') {
      continue
    }
    if (segment === '..' && resolved.length > 0) {
      resolved.pop()
      continue
    }
    const isGitDirEscape =
      resolved.length === 0 &&
      (segment === '.git' || (segment.toLowerCase() === '.git' && (await isRepoCaseInsensitive())))
    if (segment === '..' || isGitDirEscape) {
      const done = await escapeToHost(
        buildEscapedHostPath({
          ownRoot,
          wslDistro: input.wslDistro,
          relativeSegments: [isGitDirEscape ? '.git' : segment, ...pending]
        })
      )
      if (done) {
        return done
      }
      continue
    }

    const stepPath = [...resolved, segment].join('/')
    let entry = missingTreePaths.has(stepPath)
      ? null
      : await lookupCommitTreeEntry(input.topTarget, input.commitOid, input.longPaths, stepPath)
    if (!entry) {
      missingTreePaths.add(stepPath)
      if (await isRepoCaseInsensitive()) {
        entry = await lookupCommitTreeEntryCaseInsensitive(
          input.topTarget,
          input.commitOid,
          input.longPaths,
          resolved,
          segment
        )
      }
    }
    const done = entry
      ? await handleTreeEntry(entry, [...resolved], [...pending], true)
      : await stepMissingTreeEntry(segment, stepPath)
    if (done) {
      return done
    }
  }

  return fallbackResult()
}
