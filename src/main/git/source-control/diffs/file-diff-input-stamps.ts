import * as path from 'node:path'
import type { GitDiffReadOptions } from './git-blob-read'
import type { WorktreeDiffStamp } from '../input-stamps/worktree-diff-stamp'
import { readHostFilesStamp, readWorktreePathsDiffStamp } from '../input-stamps/worktree-diff-stamp'
import { readStampedGitConfig } from '../input-stamps/stamped-git-config'
import { addGitattributesStampPaths } from '../input-stamps/gitattributes-stamp-paths'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { gitReportedPath } from '../git-pathspec'
import { isImageOrPdfPreviewPath } from './textconv-driver'

type FileDiffStampOptions = GitDiffReadOptions & { oldPath?: string }

/** Besides HEAD, index and file, a raw result depends on whether config and attributes give a side a textconv driver. */
export async function readFileDiffStamp(
  worktreePath: string,
  filePath: string,
  staged: boolean,
  compareAgainstHead: boolean,
  options: FileDiffStampOptions,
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
  options: FileDiffStampOptions,
  revalidateAgedConfigByStat: boolean
): Promise<WorktreeDiffStamp | null> {
  if (
    isImageOrPdfPreviewPath(filePath) &&
    (!renameSourceApplies ||
      options.oldPath === undefined ||
      isImageOrPdfPreviewPath(options.oldPath))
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
