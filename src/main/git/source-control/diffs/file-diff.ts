import * as path from 'node:path'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitReportedPath } from '../git-pathspec'
import { gitDiffReadOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe, settledDiffCache } from '../git-read-cache-invalidation'
import { readTrackedLetterCase } from '../tracked-letter-case'
import { addGitattributesStampPaths } from '../input-stamps/gitattributes-stamp-paths'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'
import {
  readHostFilesStamp,
  readWorktreePathsDiffStamp,
  type WorktreeDiffStamp
} from '../input-stamps/worktree-diff-stamp'
import { buildBlobDiffResult, buildReadableBlobDiffResult } from './diff-result'
import { isImageOrPdfPreviewPath } from './textconv-driver'
import {
  blobConversion,
  type BlobConversion,
  type GitBlobReadResult,
  type GitDiffReadOptions,
  readDiffEntry,
  readGitBlobAtIndexPath,
  readGitBlobAtOidPath,
  UnreadableGitBlobError
} from './git-blob-read'
import { readWorktreeFile } from './worktree-file-read'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import {
  isUnfetchedBlobError,
  readEmptyEntryHeadSource,
  readStagedRenameSource,
  readUnstagedRenameSource
} from './staged-rename-source'
import {
  findContainingSubmodule,
  listSubmodulePaths,
  resolveSubmoduleWorktreePath
} from '../submodules/submodule-paths'
import {
  readGitlinkOidFromIndex,
  readGitlinkOidFromTree,
  readWorkingSubmoduleHead,
  subprojectCommitText
} from '../submodules/submodule-gitlink-oid'
import { buildSubmoduleInnerDiff, buildSubmodulePointerDiff } from '../submodules/submodule-diff'
import { getRepoRelativePrefix, isEmptyBlobObjectName } from '../mutations/intent-to-add-discard'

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
    options.stagedInSubmodule === true,
    options.oldPath ?? null,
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

/** Besides HEAD, index and file, a raw result depends on whether config and attributes give a side a textconv driver. */
async function readFileDiffStamp(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  options: FileDiffOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  const [baseStamp, textconvStamp] = await Promise.all([
    // A staged diff compares HEAD to the index, so the working tree is not one of its inputs.
    readWorktreePathsDiffStamp(worktreePath, staged ? [] : [filePath], options),
    readTextconvInputsStamp(worktreePath, filePath, staged, options, revalidateAgedConfigByStat)
  ])
  if (!baseStamp || !textconvStamp) {
    return null
  }
  return {
    value: JSON.stringify([baseStamp.value, textconvStamp.value]),
    newestTimestampMs: Math.max(baseStamp.newestTimestampMs, textconvStamp.newestTimestampMs),
    capturedAtMs: Math.min(baseStamp.capturedAtMs, textconvStamp.capturedAtMs)
  }
}

/** Stamp the configured textconv drivers and, when any exist, the attribute files that can assign one. */
async function readTextconvInputsStamp(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  options: FileDiffOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  if (
    isImageOrPdfPreviewPath(filePath) &&
    (!staged || options.oldPath === undefined || isImageOrPdfPreviewPath(options.oldPath))
  ) {
    return { value: '[]', newestTimestampMs: Number.NEGATIVE_INFINITY, capturedAtMs: Date.now() }
  }
  // Revalidates the config files it was read from; null where the host cannot stamp them (WSL Git).
  const config = await readStampedGitConfig(worktreePath, options, {
    revalidateAgedByStat: revalidateAgedConfigByStat
  })
  if (!config || config.diffTextconvDrivers.size === 0) {
    // Without a stampable driver the base stamp alone decides reuse, as for any raw diff.
    return { value: '[]', newestTimestampMs: Number.NEGATIVE_INFINITY, capturedAtMs: Date.now() }
  }
  const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostWorktreePath) {
    return null
  }
  const gitattributesPaths = new Set<string>()
  // Windows callers pass backslash-separated paths; the ancestor walk splits on '/'.
  addGitattributesStampPaths(gitattributesPaths, gitReportedPath(filePath, worktreePath, options))
  if (staged && options.oldPath !== undefined) {
    addGitattributesStampPaths(
      gitattributesPaths,
      gitReportedPath(options.oldPath, worktreePath, options)
    )
  }
  const attributesStamp = await readHostFilesStamp([
    ...[...gitattributesPaths].map((repoPath) => path.join(hostWorktreePath, repoPath)),
    ...config.attributeFiles
  ])
  return (
    attributesStamp && {
      ...attributesStamp,
      value: JSON.stringify([[...config.diffTextconvDrivers].sort(), attributesStamp.value])
    }
  )
}

/** Submodule routes and failed blob reads cannot prove this repo's stamped state reusable. */
type LoadedDiff = { result: GitDiffResult; reusable: boolean }

async function readGitSide(
  worktreePath: string,
  ref: 'HEAD' | undefined,
  filePath: string,
  options: GitDiffReadOptions,
  conversion: BlobConversion,
  staged: boolean
): Promise<GitBlobReadResult> {
  const blob = await (ref
    ? readGitBlobAtOidPath(worktreePath, ref, filePath, options, conversion)
    : readGitBlobAtIndexPath(worktreePath, filePath, options, conversion))
  if (!blob.failed) {
    return blob
  }
  const entry = await readDiffEntry(worktreePath, ref, filePath, options)
  if (entry?.type === 'blob') {
    throw new UnreadableGitBlobError(filePath, entry.oid)
  }
  // Removing a submodule also removes its .gitmodules entry, but HEAD still records the pointer.
  if (staged && entry?.type === 'commit') {
    return { content: subprojectCommitText(entry.oid), isBinary: false, exists: true }
  }
  return blob
}

function submoduleDiffOptions(
  worktreePath: string,
  submodulePath: string,
  options: FileDiffOptions
): FileDiffOptions {
  if (!options.oldPath) {
    return options
  }
  const prefix = `${submodulePath}/`
  const oldPath = gitReportedPath(options.oldPath, worktreePath, options)
  return {
    ...options,
    oldPath: oldPath.startsWith(prefix) ? oldPath.slice(prefix.length) : undefined
  }
}

/** An open tab outlives its rename: once the left side holds the new name, the old one is unrelated. */
async function currentRenameOptions(
  submoduleWorktreePath: string,
  leftRev: string,
  innerPath: string,
  options: FileDiffOptions
): Promise<FileDiffOptions> {
  if (!options.oldPath) {
    return options
  }
  const entry = await readDiffEntry(submoduleWorktreePath, leftRev, innerPath, options)
  return entry && entry.type !== 'tree' ? { ...options, oldPath: undefined } : options
}

async function submoduleCommitRange(
  worktreePath: string,
  submodule: string,
  submoduleWorktreePath: string,
  staged: boolean,
  compareAgainstHead: boolean,
  options: FileDiffOptions
): Promise<{ fromOid: string; toOid: string } | null> {
  // A staged child row, or a HEAD comparison with this flag, uses the submodule's own HEAD, not the parent's pointer.
  if ((staged || compareAgainstHead) && options.stagedInSubmodule) {
    // A deinitialized directory lets Git silently discover the enclosing repository.
    if (await getRepoRelativePrefix(submoduleWorktreePath, options)) {
      throw new UnreadableGitBlobError(submodule, 'HEAD')
    }
    return null
  }
  const fromOid = staged
    ? await readGitlinkOidFromTree(worktreePath, 'HEAD', submodule, options)
    : (await readGitlinkOidFromIndex(worktreePath, submodule, options)) ||
      (await readGitlinkOidFromTree(worktreePath, 'HEAD', submodule, options))
  const toOid = staged
    ? await readGitlinkOidFromIndex(worktreePath, submodule, options)
    : await readWorkingSubmoduleHead(submoduleWorktreePath, options)
  return fromOid && toOid && fromOid !== toOid ? { fromOid, toOid } : null
}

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
            options
          )
        )
      }
      const innerPath = normalizedFilePath.slice(matchedSubmodule.length + 1)
      const innerOptions = submoduleDiffOptions(worktreePath, matchedSubmodule, options)
      const range = await submoduleCommitRange(
        worktreePath,
        matchedSubmodule,
        submoduleWorktreePath,
        staged,
        compareAgainstHead,
        options
      )
      // A moved gitlink represents committed changes even when the submodule worktree is clean.
      if (range) {
        const { fromOid, toOid } = range
        return notReusable(
          await buildSubmoduleInnerDiff(
            submoduleWorktreePath,
            innerPath,
            fromOid,
            toOid,
            staged,
            await currentRenameOptions(submoduleWorktreePath, fromOid, innerPath, innerOptions),
            compareAgainstHead
          )
        )
      }
      // The inner read stamps and caches against the submodule's own repo state.
      return notReusable(
        await getDiff(
          submoduleWorktreePath,
          innerPath,
          staged,
          compareAgainstHead,
          staged
            ? await currentRenameOptions(submoduleWorktreePath, 'HEAD', innerPath, {
                ...innerOptions,
                stagedInSubmodule: undefined
              })
            : { ...innerOptions, oldPath: undefined }
        )
      )
    }
  }

  if (staged && options.stagedInSubmodule) {
    throw new UnreadableGitBlobError(filePath, 'HEAD')
  }

  let checkedRenames = false
  let blobs: [GitBlobReadResult, GitBlobReadResult]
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

  const readHeadBlob = (headPath: string): Promise<GitBlobReadResult> =>
    readGitSide(worktreePath, 'HEAD', headPath, options, leftConversion, staged)
  const readIndexBlob = (indexPath: string): Promise<GitBlobReadResult> =>
    readGitSide(worktreePath, undefined, indexPath, options, conversion, staged)
  try {
    if (staged) {
      // HEAD and index blobs are independent; read them concurrently.
      const readStagedSides = (
        stagedPath: string
      ): Promise<[GitBlobReadResult, GitBlobReadResult]> => {
        const headPath = options.oldPath ?? stagedPath
        return Promise.all([readHeadBlob(headPath), readIndexBlob(stagedPath)])
      }
      blobs = await readStagedSides(filePath)
      // One missing side is a real add or delete; only a path Git spells differently misses both.
      if (blobs.every((blob) => !blob.exists && !blob.failed)) {
        const trackedPath = await readTrackedLetterCase(worktreePath, filePath, options)
        if (trackedPath !== null) {
          blobs = await readStagedSides(trackedPath)
        }
      }
    } else {
      const readRenameSource = (
        lookup: typeof readUnstagedRenameSource,
        target: string
      ): Promise<string | undefined> =>
        lookup(worktreePath, target, options, offlineGitEnv()).catch((error: unknown) => {
          options.signal?.throwIfAborted()
          if (isUnfetchedBlobError(error)) {
            return undefined
          }
          throw new UnreadableGitBlobError(target, compareAgainstHead ? 'HEAD' : 'index')
        })
      const readOriginal = (
        source: string,
        ref: 'HEAD' | undefined
      ): Promise<GitBlobReadResult> => {
        const original = blobConversion(worktreePath, source, options, 'checkout')
        return readGitSide(worktreePath, ref, source, options, original, false)
      }
      // A path missing from the index (untracked, even if HEAD has it) has an empty left side.
      const readHeadSide = async (): Promise<GitBlobReadResult> => {
        const blob = await readHeadBlob(filePath)
        if (blob.exists || blob.failed) {
          return blob
        }
        const trackedPath = await readTrackedLetterCase(worktreePath, filePath, options)
        const head = trackedPath === null ? blob : await readHeadBlob(trackedPath)
        if (head.exists || head.failed) {
          return head
        }
        const target = trackedPath ?? filePath
        // An untracked file cannot be a staged rename. Avoid scanning the index for rename pairs.
        const entry = await readDiffEntry(worktreePath, undefined, target, options, 'preview')
        if (entry?.type !== 'blob') {
          return head
        }
        // Neither rename settings nor the source path's attributes are in the destination stamp.
        checkedRenames = true
        const source = await readRenameSource(
          isEmptyBlobObjectName(entry.oid) ? readEmptyEntryHeadSource : readStagedRenameSource,
          target
        )
        return source ? readOriginal(source, 'HEAD') : head
      }
      // `git add -N` leaves an empty index entry at a rename's destination.
      const readIndexSide = async (): Promise<GitBlobReadResult> => {
        const index = await readIndexBlob(filePath)
        if (!isEmptyTextBlob(index)) {
          return index
        }
        checkedRenames = true
        const source = await readRenameSource(readUnstagedRenameSource, filePath)
        const original = source ? await readOriginal(source, undefined) : undefined
        // A concurrent `git add` can fill the entry or drop the source during the scan.
        const current = await readIndexBlob(filePath)
        return original?.exists && isEmptyTextBlob(current) ? original : current
      }
      blobs = await Promise.all([
        // Only the editor names a file as the disk does; other callers pass Git's own spelling.
        compareAgainstHead ? readHeadSide() : readIndexSide(),
        readWorktreeFile(worktreePath, filePath, options)
      ])
    }
  } catch (error) {
    if (error instanceof UnreadableGitBlobError) {
      throw error
    }
    return notReusable(
      await buildBlobDiffResult(undefined, undefined, filePath, options.maxContentBytes)
    )
  }

  const [leftBlob, rightBlob] = blobs
  const result = await buildReadableBlobDiffResult(
    leftBlob,
    rightBlob,
    filePath,
    options.maxContentBytes,
    compareAgainstHead
  )
  // Converted output and the LFS store can change independently of the stamp.
  const reusable =
    !checkedRenames &&
    canReuseBlob(leftBlob) &&
    canReuseBlob(rightBlob) &&
    !(await conversion.hasDriver) &&
    !(await leftConversion.hasDriver)
  return { result, reusable }
}

function isEmptyTextBlob(blob: GitBlobReadResult): boolean {
  return blob.exists && !blob.failed && !blob.isBinary && blob.content === ''
}

function canReuseBlob(blob: GitBlobReadResult): boolean {
  return !blob.failed && !blob.lfsPointer
}

function notReusable(result: GitDiffResult): LoadedDiff {
  return { result, reusable: false }
}
