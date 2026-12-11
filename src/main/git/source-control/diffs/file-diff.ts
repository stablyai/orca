import * as path from 'node:path'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { gitDiffEncodingKey } from '../../../../shared/git/diff/git-diff-encoding'
import { joinWslUncGitPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitReportedPath } from '../git-pathspec'
import { gitRuntimeOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe, settledDiffCache } from '../git-read-cache-invalidation'
import { addGitattributesStampPaths } from '../input-stamps/gitattributes-stamp-paths'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'
import {
  readHostFilesStamp,
  readWorktreePathsDiffStamp,
  type WorktreeDiffStamp
} from '../input-stamps/worktree-diff-stamp'
import { buildDiffResult } from './diff-result'
import { isImageOrPdfPreviewPath } from './textconv-driver'
import {
  blobConversion,
  type GitBlobReadResult,
  type GitDiffReadOptions,
  readGitBlobAtIndexPath,
  readGitBlobAtOidPath,
  readWorkingTreeFile
} from './git-blob-read'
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
    staged || compareAgainstHead ? (options.oldPath ?? null) : null,
    gitDiffEncodingKey(options),
    ...gitRuntimeOptionsKey(options)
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
  const stamp = await readFileDiffStamp(
    worktreePath,
    filePath,
    staged,
    compareAgainstHead,
    options,
    hasCachedDiff
  )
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
  compareAgainstHead: boolean,
  options: FileDiffOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  const renameSourceApplies = (staged || compareAgainstHead) && options.oldPath !== undefined
  const [baseStamp, textconvStamp] = await Promise.all([
    // A staged diff compares HEAD to the index, so the working tree is not one of its inputs.
    readWorktreePathsDiffStamp(worktreePath, staged ? [] : [filePath], options),
    readTextconvInputsStamp(
      worktreePath,
      filePath,
      renameSourceApplies,
      options,
      revalidateAgedConfigByStat
    )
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
  renameSourceApplies: boolean,
  options: FileDiffOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  if (
    isImageOrPdfPreviewPath(filePath) &&
    (!renameSourceApplies || options.oldPath === undefined || isImageOrPdfPreviewPath(options.oldPath))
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
  if (renameSourceApplies && options.oldPath !== undefined) {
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
    const matchedSubmodule = findContainingSubmodule(submodulePaths, filePath)
    if (matchedSubmodule) {
      // Validate .gitmodules paths so crafted entries cannot escape the worktree.
      const submoduleWorktreePath = resolveSubmoduleWorktreePath(worktreePath, matchedSubmodule)
      const normalizedFilePath = filePath.replace(/\\/g, '/').replace(/\/+$/, '')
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

  let originalContent = ''
  let modifiedContent = ''
  let originalIsBinary = false
  let modifiedIsBinary = false
  let modifiedDeleted = false
  let readFailed = false
  let tooLarge = false
  let modifiedUtf8DiskSignature: GitBlobReadResult['utf8DiskSignature']
  const conversion = blobConversion(
    worktreePath,
    filePath,
    options,
    // The working-tree side is editable, so show the Git side as checkout would write it.
    staged ? 'textconv' : 'checkout'
  )
  // A staged rename's original lives at `oldPath`; the same is true of a working-tree read whose
  // original comes from HEAD.
  const renameSource = staged || compareAgainstHead ? options.oldPath : undefined
  const leftConversion =
    renameSource !== undefined ? blobConversion(worktreePath, renameSource, options) : conversion

  try {
    if (staged) {
      // HEAD and index blobs are independent; read them concurrently.
      const [leftBlob, rightBlob] = await Promise.all([
        readGitBlobAtOidPath(
          worktreePath,
          'HEAD',
          options.oldPath ?? filePath,
          options,
          leftConversion
        ),
        readGitBlobAtIndexPath(worktreePath, filePath, options, conversion)
      ])
      originalContent = leftBlob.content
      originalIsBinary = leftBlob.isBinary
      modifiedContent = rightBlob.content
      modifiedIsBinary = rightBlob.isBinary
      modifiedDeleted = !rightBlob.exists && !rightBlob.failed
      readFailed = leftBlob.failed === true || rightBlob.failed === true
      tooLarge = leftBlob.tooLarge === true || rightBlob.tooLarge === true
    } else {
      // A path missing from the index (untracked, even if HEAD has it) has an empty left side.
      // WSL Git can use a Linux cwd while Node needs its Win32 spelling.
      const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
      const [leftBlob, workingTreeBlob] = await Promise.all([
        compareAgainstHead
          ? readGitBlobAtOidPath(
              worktreePath,
              'HEAD',
              options.oldPath ?? filePath,
              options,
              leftConversion
            )
          : readGitBlobAtIndexPath(worktreePath, filePath, options, conversion),
        hostWorktreePath
          ? readWorkingTreeFile(
              joinWslUncGitPath(
                hostWorktreePath,
                gitReportedPath(filePath, worktreePath, options)
              ) ?? path.join(hostWorktreePath, filePath),
              options
            )
          : Promise.resolve(UNSPELLABLE_WORKING_TREE_READ)
      ])
      originalContent = leftBlob.content
      originalIsBinary = leftBlob.isBinary
      modifiedContent = workingTreeBlob.content
      modifiedIsBinary = workingTreeBlob.isBinary
      modifiedDeleted = !workingTreeBlob.exists
      readFailed = leftBlob.failed === true || workingTreeBlob.failed === true
      tooLarge = leftBlob.tooLarge === true || workingTreeBlob.tooLarge === true
      modifiedUtf8DiskSignature = workingTreeBlob.utf8DiskSignature
    }
  } catch {
    readFailed = true
  }

  const result = buildDiffResult(
    originalContent,
    modifiedContent,
    originalIsBinary,
    modifiedIsBinary,
    filePath,
    tooLarge
  )
  // Converted output depends on config, keys and tools the stamp doesn't cover.
  const reusable = !readFailed && !(await conversion.hasDriver) && !(await leftConversion.hasDriver)
  // Mark proven deletions so previewers can distinguish them from failed empty reads.
  if (result.kind === 'binary' && modifiedDeleted) {
    return { result: { ...result, modifiedDeleted: true }, reusable }
  }
  if (result.kind === 'text' && !result.largeDiffRenderLimit && modifiedUtf8DiskSignature) {
    result.modifiedUtf8DiskSignature = await modifiedUtf8DiskSignature()
  }
  return { result, reusable }
}

/** A worktree path with no host spelling is a read failure, never a proven deletion. */
const UNSPELLABLE_WORKING_TREE_READ: GitBlobReadResult = {
  content: '',
  isBinary: false,
  exists: true,
  failed: true
}

function notReusable(result: GitDiffResult): LoadedDiff {
  return { result, reusable: false }
}
