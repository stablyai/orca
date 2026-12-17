import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitReportedPath } from '../git-pathspec'
import { gitDiffReadOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe, settledDiffCache } from '../git-read-cache-invalidation'
import {
  attributesReadFromTree,
  readAttributeFilesStamp
} from '../input-stamps/gitattributes-stamp-paths'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'
import {
  readWorktreePathsDiffStamp,
  type WorktreeDiffStamp
} from '../input-stamps/worktree-diff-stamp'
import { buildBlobDiffResult } from './diff-result'
import { blobConversion } from './blob-conversion'
import {
  type GitBlobReadResult,
  type GitDiffReadOptions,
  readGitBlobAtIndexPath,
  readGitBlobAtOidPath
} from './git-blob-read'
import { readWorkingTreeSide } from './working-tree-side'
import {
  findContainingSubmodule,
  listSubmodulePaths,
  resolveSubmoduleWorktreePath
} from '../submodules/submodule-paths'
import {
  readGitlinkOidFromIndex,
  readGitlinkOidFromTree,
  readWorkingSubmoduleHead
} from '../submodules/submodule-gitlink-oid'
import {
  buildSubmoduleInnerCommitRangeDiff,
  buildSubmodulePointerDiff
} from '../submodules/submodule-diff'

type FileDiffOptions = GitDiffReadOptions & { oldPath?: string }

export async function getDiff(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  compareAgainstHead = false,
  options: FileDiffOptions = {}
): Promise<GitDiffResult> {
  const readKey = stableInFlightKey([
    'diff',
    worktreePath,
    filePath,
    staged,
    compareAgainstHead,
    staged ? (options.oldPath ?? null) : null,
    ...gitDiffReadOptionsKey(filePath, options)
  ])
  // Register before any await so concurrent reads also coalesce settled-cache lookup I/O.
  return gitDiffReadDedupe.run(readKey, () =>
    loadDiffThroughSettledCache(
      readKey,
      worktreePath,
      filePath,
      staged,
      compareAgainstHead,
      options
    )
  )
}

/** Reuse only proven inputs; stamp before reading so later state changes invalidate the cached result. */
async function loadDiffThroughSettledCache(
  readKey: string,
  worktreePath: string,
  filePath: string,
  staged: boolean,
  compareAgainstHead: boolean,
  options: FileDiffOptions
): Promise<GitDiffResult> {
  // Start the mutation fence before awaited stats so writes during stamp collection also invalidate the read.
  const readGeneration = settledDiffCache.beginRead()
  const hasCachedDiff = settledDiffCache.peek(readKey) !== undefined
  const stamp = await readFileDiffStamp(worktreePath, filePath, staged, options, hasCachedDiff)
  const cached = settledDiffCache.get(readKey, stamp)
  if (cached) {
    return cached
  }
  const loaded = await loadDiff(worktreePath, filePath, staged, compareAgainstHead, options)
  if (loaded.reusable) {
    settledDiffCache.set(readKey, stamp, loaded.result, readGeneration)
  }
  return loaded.result
}

/** Besides HEAD, index and file, a raw result depends on whether config and attributes give a side a conversion. */
async function readFileDiffStamp(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  options: FileDiffOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  const [baseStamp, conversionStamp] = await Promise.all([
    // A staged diff compares HEAD to the index, so the working tree is not one of its inputs.
    readWorktreePathsDiffStamp(worktreePath, staged ? [] : [filePath], options),
    readConversionInputsStamp(worktreePath, filePath, staged, options, revalidateAgedConfigByStat)
  ])
  if (!baseStamp || !conversionStamp) {
    return null
  }
  return {
    value: JSON.stringify([baseStamp.value, conversionStamp.value]),
    newestTimestampMs: Math.max(baseStamp.newestTimestampMs, conversionStamp.newestTimestampMs),
    capturedAtMs: Math.min(baseStamp.capturedAtMs, conversionStamp.capturedAtMs)
  }
}

/** Stamp what decides a side's conversion: the configured drivers, the EOL config, and the attribute files that can select one. */
async function readConversionInputsStamp(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  options: FileDiffOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  // Revalidates the config files it was read from; null where the host cannot stamp them (WSL Git).
  const config = await readStampedGitConfig(worktreePath, options, {
    revalidateAgedByStat: revalidateAgedConfigByStat
  })
  // A tree's attributes change while every attribute file stays as it was.
  if (attributesReadFromTree(config)) {
    return null
  }
  if (!config || (staged && config.diffTextconvDrivers.size === 0)) {
    // Staged sides convert only through a textconv driver; on an unstampable host the base stamp decides reuse.
    return { value: '[]', newestTimestampMs: Number.NEGATIVE_INFINITY, capturedAtMs: Date.now() }
  }
  // An unstaged side also takes checkout conversion, which an attribute file can enable at any time.
  const attributes = await readAttributeFilesStamp(
    worktreePath,
    staged && options.oldPath !== undefined ? [filePath, options.oldPath] : [filePath],
    config.attributeFiles,
    options
  )
  return (
    attributes && {
      ...attributes,
      value: JSON.stringify([
        [...config.diffTextconvDrivers].sort(),
        [...config.checkoutFilterDrivers].sort(),
        config.values.get('core.autocrlf') ?? null,
        config.values.get('core.eol') ?? null,
        attributes.value
      ])
    }
  )
}

/** Submodule routes and failed blob reads cannot prove this repo's stamped state reusable. */
type LoadedDiff = { result: GitDiffResult; reusable: boolean }

async function loadDiff(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  compareAgainstHead: boolean,
  options: FileDiffOptions
): Promise<LoadedDiff> {
  // Gitlinks are not blobs: route root paths to pointer diffs and inner paths to submodule reads.
  const submodulePaths = await listSubmodulePaths(worktreePath, options)
  if (submodulePaths.length > 0) {
    const normalizedFilePath = gitReportedPath(filePath, worktreePath, options).replace(/\/+$/, '')
    const matchedSubmodule = findContainingSubmodule(submodulePaths, normalizedFilePath)
    if (matchedSubmodule) {
      // Validate .gitmodules paths so crafted entries cannot escape the worktree.
      const submoduleWorktreePath = resolveSubmoduleWorktreePath(worktreePath, matchedSubmodule)
      if (normalizedFilePath === matchedSubmodule) {
        return notReusable(
          await buildSubmodulePointerDiff(
            worktreePath,
            matchedSubmodule,
            staged,
            compareAgainstHead,
            options,
            submoduleWorktreePath
          )
        )
      }
      const innerPath = normalizedFilePath.slice(matchedSubmodule.length + 1)
      const fromOid = staged
        ? await readGitlinkOidFromTree(worktreePath, 'HEAD', matchedSubmodule, options)
        : (await readGitlinkOidFromIndex(worktreePath, matchedSubmodule, options)) ||
          (await readGitlinkOidFromTree(worktreePath, 'HEAD', matchedSubmodule, options))
      const toOid = staged
        ? await readGitlinkOidFromIndex(worktreePath, matchedSubmodule, options)
        : await readWorkingSubmoduleHead(submoduleWorktreePath, options)
      // A moved gitlink represents committed changes even when the submodule worktree is clean.
      if (fromOid && toOid && fromOid !== toOid) {
        return notReusable(
          await buildSubmoduleInnerCommitRangeDiff(
            submoduleWorktreePath,
            innerPath,
            fromOid,
            toOid,
            options,
            // The unstaged route is editable, so it shows checkout bytes.
            staged ? 'textconv' : 'checkout'
          )
        )
      }
      // The inner read stamps and caches against the submodule's own repo state.
      return notReusable(
        await getDiff(submoduleWorktreePath, innerPath, staged, compareAgainstHead, {
          ...options,
          oldPath: undefined
        })
      )
    }
  }

  let blobs: [GitBlobReadResult, GitBlobReadResult]
  let conversionFailed = false
  const conversion = blobConversion(
    worktreePath,
    filePath,
    options,
    // The working-tree side is editable, so show the Git side as checkout would write it.
    staged ? 'textconv' : 'checkout'
  )
  const leftConversion =
    staged && options.oldPath !== undefined
      ? blobConversion(worktreePath, options.oldPath, options)
      : conversion

  try {
    if (staged) {
      // HEAD and index blobs are independent; read them concurrently.
      blobs = await Promise.all([
        readGitBlobAtOidPath(
          worktreePath,
          'HEAD',
          options.oldPath ?? filePath,
          options,
          leftConversion
        ),
        readGitBlobAtIndexPath(worktreePath, filePath, options, conversion)
      ])
      conversionFailed = blobs[0].conversionFailed === true || blobs[1].conversionFailed === true
    } else {
      // A path missing from the index (untracked, even if HEAD has it) has an empty left side.
      blobs = await Promise.all([
        compareAgainstHead
          ? readGitBlobAtOidPath(worktreePath, 'HEAD', filePath, options, conversion)
          : readGitBlobAtIndexPath(worktreePath, filePath, options, conversion),
        readWorkingTreeSide(worktreePath, filePath, options)
      ])
      conversionFailed = blobs[0].conversionFailed === true
    }
  } catch {
    return notReusable(buildBlobDiffResult(undefined, undefined, filePath, options.maxContentBytes))
  }

  const [leftBlob, rightBlob] = blobs
  const result = buildBlobDiffResult(
    leftBlob,
    rightBlob,
    filePath,
    options.maxContentBytes,
    !rightBlob.exists && !rightBlob.failed
  )
  // Converted output depends on config, keys and tools the stamp doesn't cover, stored bytes shown
  // for a failed conversion are not what the diff becomes once it succeeds, and the LFS store changes
  // on its own.
  const reusable =
    canReuseBlob(leftBlob) &&
    canReuseBlob(rightBlob) &&
    !conversionFailed &&
    (await conversion.cacheable) &&
    (await leftConversion.cacheable)
  if (result.kind === 'text' && !result.largeDiffRenderLimit && rightBlob.utf8DiskSignature) {
    result.modifiedUtf8DiskSignature = await rightBlob.utf8DiskSignature()
  }
  return { result, reusable }
}

function canReuseBlob(blob: GitBlobReadResult): boolean {
  return !blob.failed && !blob.lfsPointer
}

function notReusable(result: GitDiffResult): LoadedDiff {
  return { result, reusable: false }
}
