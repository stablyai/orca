import * as path from 'node:path'
import type { GitDiffResult } from '../../../../shared/git/diff/git-diff-compare-types'
import { joinWslUncGitPath } from '../../../../shared/file-access/wsl-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { stableInFlightKey } from '../../../../shared/concurrency/in-flight-promise-dedupe'
import { gitReportedPath } from '../git-pathspec'
import { gitDiffReadOptionsKey } from '../git-runtime-options-cache-key'
import { gitDiffReadDedupe, settledDiffCache } from '../git-read-cache-invalidation'
import { readTrackedLetterCase } from '../tracked-letter-case'
import { buildBlobDiffResult } from './diff-result'
import { readFileDiffStamp } from './file-diff-input-stamps'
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
  const conversion = blobConversion(
    worktreePath,
    filePath,
    options,
    staged ? 'textconv' : 'checkout'
  )
  // A staged rename's original lives at `oldPath`; the same is true of a working-tree read whose
  // original comes from HEAD.
  const renameSource = staged || compareAgainstHead ? options.oldPath : undefined
  const leftConversion =
    renameSource !== undefined
      ? blobConversion(worktreePath, renameSource, options, conversion.mode)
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
    } else {
      // A path missing from the index (untracked, even if HEAD has it) has an empty left side.
      // WSL Git can use a Linux cwd while Node needs its Win32 spelling.
      const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
      const readHeadSide = async (): Promise<GitBlobReadResult> => {
        const headPath = renameSource ?? filePath
        const blob = await readGitBlobAtOidPath(
          worktreePath,
          'HEAD',
          headPath,
          options,
          leftConversion
        )
        if (blob.exists || blob.failed) {
          return blob
        }
        const trackedPath = await readTrackedLetterCase(worktreePath, headPath, options)
        return trackedPath === null
          ? blob
          : readGitBlobAtOidPath(worktreePath, 'HEAD', trackedPath, options, leftConversion)
      }
      blobs = await Promise.all([
        // Only the editor names a file as the disk does; other callers pass Git's own spelling.
        compareAgainstHead
          ? readHeadSide()
          : readGitBlobAtIndexPath(worktreePath, filePath, options, conversion),
        hostWorktreePath
          ? readWorkingTreeFile(
              joinWslUncGitPath(
                hostWorktreePath,
                gitReportedPath(filePath, worktreePath, options)
              ) ?? path.join(hostWorktreePath, filePath),
              options,
              // A symlinked ancestor must not carry the read outside the worktree.
              hostWorktreePath
            )
          : Promise.resolve(UNSPELLABLE_WORKING_TREE_READ)
      ])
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
  // An empty text side would show every line as removed. Changes mode (compareAgainstHead) shows the editor's
  // own text, so it still needs the HEAD side; a binary result makes no such claim.
  if (rightBlob.failed && result.kind === 'text' && !compareAgainstHead) {
    throw new Error(
      `Could not read ${filePath}. Another program may be using it, or Orca may lack permission.`
    )
  }
  // Converted output and the LFS store can change independently of the stamp.
  const reusable =
    canReuseBlob(leftBlob) &&
    canReuseBlob(rightBlob) &&
    !(await conversion.hasDriver) &&
    !(await leftConversion.hasDriver)
  if (result.kind === 'text' && !result.largeDiffRenderLimit && rightBlob.utf8DiskSignature) {
    result.modifiedUtf8DiskSignature = await rightBlob.utf8DiskSignature()
  }
  if (result.kind === 'text' && rightBlob.isSymlink) {
    result.modifiedIsSymlink = true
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

function canReuseBlob(blob: GitBlobReadResult): boolean {
  return !blob.failed && !blob.lfsPointer
}

function notReusable(result: GitDiffResult): LoadedDiff {
  return { result, reusable: false }
}
