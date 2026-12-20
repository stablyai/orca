import { readFile, stat } from 'node:fs/promises'
import { isRasterImagePath } from '../../../../shared/file-preview/file-preview-kind'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { parseGitLfsPointer } from '../../objects/git-lfs-pointer'
import { readCachedLfsImage } from './git-lfs-image'
import { gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { gitReportedPath } from '../git-pathspec'
import { listPathEntry, verifyMissingBlobPath } from './git-blob-path-lookup'
import { hasTextconvDriver, isImageOrPdfPreviewPath } from './textconv-driver'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { diskSignatureOfUtf8 } from '../../../filesystem/local-file-io/utf8-disk-signature'
import { decodeGitDiffUtf16Text, decodeLegacyGitDiffText } from './git-diff-text-encoding'
import { tryReadGitBlobFromBatchPool } from './git-cat-file-batch-pool'
import { subprojectCommitText } from '../submodules/submodule-gitlink-oid'

export type GitDiffContentOptions = GitDiffEncodingOptions & { maxContentBytes?: number }
export type GitDiffReadOptions = GitRuntimeOptions & GitDiffContentOptions

export type GitBlobReadResult = {
  content: string
  isBinary: boolean
  exists: boolean
  utf8DiskSignature?: () => Promise<string>
  /** Unknown presence: never cache a diff whose empty side came from an incomplete read. */
  failed?: boolean
  /** Fetching or pruning an object changes the preview without changing the index or HEAD. */
  lfsPointer?: string
  /** Past MAX_GIT_SHOW_BYTES: left unread and reported binary, so older diff readers stay safe. */
  tooLarge?: boolean
}

const TOO_LARGE_BLOB: GitBlobReadResult = {
  content: '',
  isBinary: true,
  exists: true,
  tooLarge: true
}

/**
 * How a path with a textconv driver is shown: `textconv` is the text `git diff` shows (read-only
 * sides); `checkout` is what checkout writes, so reverts into an editable side restore real bytes.
 */
export type BlobConversion = { mode: 'textconv' | 'checkout'; hasDriver: Promise<boolean> }
type GitBlobConversion = BlobConversion | { mode: 'raw' }

/** Start one driver lookup to share between both sides of a diff. */
export function blobConversion(
  worktreePath: string,
  filePath: string,
  options: GitRuntimeOptions,
  mode: BlobConversion['mode'] = 'textconv'
): BlobConversion {
  return { mode, hasDriver: hasTextconvDriver(worktreePath, filePath, options) }
}

/** Omitting `conversion` looks up the path's driver and applies textconv. */
export function readGitBlobAtIndexPath(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions = {},
  conversion?: BlobConversion,
  repoPrefix?: Promise<string | null>
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, undefined, filePath, options, conversion, repoPrefix)
}

export function readGitBlobAtOidPath(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitDiffReadOptions = {},
  conversion?: GitBlobConversion,
  repoPrefix?: Promise<string | null>
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, oid, filePath, options, conversion, repoPrefix)
}

/** For fixed commit and branch diffs: an unreadable side throws instead of showing an empty file. */
export async function readComparedBlobAtOidPath(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitDiffReadOptions,
  conversion: BlobConversion
): Promise<GitBlobReadResult> {
  const blob = await readGitBlob(worktreePath, oid, filePath, options, conversion)
  if (!blob.failed) {
    return blob
  }
  // Gitlinks and directories have no blob; a gitlink shows its pointer as the working-tree diff does.
  const entry = await readTreeEntry(worktreePath, oid, filePath, options)
  if (entry?.type === 'commit') {
    return { content: subprojectCommitText(entry.oid), isBinary: false, exists: true }
  }
  if (entry?.type === 'tree') {
    return blob
  }
  options.signal?.throwIfAborted()
  throw new Error(`Git could not read ${filePath} at ${oid.slice(0, 7)}.`)
}

/** Runs only after a failed read. */
async function readTreeEntry(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitRuntimeOptions
): Promise<{ type: string; oid: string } | undefined> {
  const stdout = await listPathEntry(
    worktreePath,
    oid,
    gitReportedPath(filePath, worktreePath, options),
    options,
    // The failed read already tried any partial-clone fetch; don't wait on the network again.
    offlineGitEnv()
  )
  // `<mode> SP <type> SP <oid> TAB <path>`
  const match = stdout?.toString('utf8').match(/^\d+ (\w+) ([0-9a-f]+)\t/)
  return match ? { type: match[1], oid: match[2] } : undefined
}

async function readGitBlob(
  worktreePath: string,
  oid: string | undefined,
  filePath: string,
  options: GitDiffReadOptions,
  conversion: GitBlobConversion | undefined,
  repoPrefix?: Promise<string | null>
): Promise<GitBlobReadResult> {
  // Blob specs need '/', but only Windows and WSL treat '\\' as a separator.
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const resolvedPrefix = repoPrefix === undefined ? '' : await repoPrefix
  if (resolvedPrefix === null) {
    return { content: '', isBinary: false, exists: false, failed: true }
  }
  const repoPath = `${resolvedPrefix}${gitPath}`
  // Peeling reads the tree, so "path does not exist in <rev>" cannot come from a missing commit.
  const rev = oid === undefined ? undefined : `${oid}^{tree}`
  const spec = `${rev ?? ''}:${repoPath}`
  const readOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    maxBuffer: MAX_GIT_SHOW_BYTES
  }
  const selectedConversion = conversion ?? blobConversion(worktreePath, filePath, options)
  let raw: Buffer | null = null
  const batched = await tryReadGitBlobFromBatchPool({
    worktreePath,
    oid,
    spec,
    maxBytes: MAX_GIT_SHOW_BYTES,
    options
  })
  if (batched.kind === 'too-large') {
    return TOO_LARGE_BLOB
  }
  if (batched.kind === 'blob') {
    raw = batched.buffer
  }
  if (raw === null) {
    try {
      // The raw read proves a blob is there: `cat-file --textconv` would print a tree listing.
      raw = (await gitExecFileAsyncBuffer(['cat-file', 'blob', '--', spec], readOptions)).stdout
    } catch (error) {
      if (isMaxBufferOverflowError(error)) {
        return TOO_LARGE_BLOB
      }
      return {
        content: '',
        isBinary: false,
        exists: false,
        failed: !(await verifyMissingBlobPath(error, worktreePath, gitPath, repoPath, options, rev))
      }
    }
  }
  if (selectedConversion.mode === 'raw') {
    return bufferToBlob(raw, filePath, undefined)
  }
  const { mode, hasDriver } = selectedConversion
  const retainUtf8DiskSignature = mode === 'checkout'
  const useDriver = await hasDriver
  const pointer = !useDriver && isRasterImagePath(filePath) ? parseGitLfsPointer(raw) : null
  if (
    pointer &&
    !pointer.hasExtensions &&
    pointer.size > 0n &&
    pointer.size <= MAX_GIT_SHOW_BYTES
  ) {
    const fallback = await bufferToBlob(raw, filePath, options, retainUtf8DiskSignature)
    const maxBytes = options.maxContentBytes
    const image =
      maxBytes === undefined || 4 * Math.ceil(Number(pointer.size) / 3) <= maxBytes
        ? await readCachedLfsImage(worktreePath, pointer, options)
        : null
    return {
      ...fallback,
      lfsPointer: fallback.content,
      ...(image ? { content: image.toString('base64'), isBinary: true } : {})
    }
  }
  if (!useDriver) {
    return bufferToBlob(raw, filePath, options, retainUtf8DiskSignature)
  }
  try {
    const { stdout } = await gitExecFileAsyncBuffer(
      ['cat-file', mode === 'checkout' ? '--filters' : '--textconv', '--', spec],
      readOptions
    )
    return await bufferToBlob(stdout, filePath, options, retainUtf8DiskSignature)
  } catch (error) {
    if (isMaxBufferOverflowError(error)) {
      return TOO_LARGE_BLOB
    }
    // A driver or filter missing from this host's PATH, or failing, must not hide the stored blob.
    return bufferToBlob(raw, filePath, options, retainUtf8DiskSignature)
  }
}

export async function readWorkingTreeFile(
  filePath: string,
  options: GitDiffEncodingOptions = {}
): Promise<GitBlobReadResult> {
  let fileStat
  try {
    fileStat = await stat(filePath)
  } catch (error) {
    // Only ENOENT proves deletion; other stat errors leave presence unknown.
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
    return { content: '', isBinary: false, exists: !missing, ...(missing ? {} : { failed: true }) }
  }
  if (!fileStat.isFile()) {
    return { content: '', isBinary: false, exists: false }
  }
  if (fileStat.size > MAX_GIT_SHOW_BYTES) {
    // Mirror the Git buffer cap so filesystem reads cannot load huge assets.
    return TOO_LARGE_BLOB
  }
  try {
    const buffer = await readFile(filePath)
    return await bufferToBlob(buffer, filePath, options, true)
  } catch {
    return { content: '', isBinary: false, exists: true, failed: true }
  }
}

async function bufferToBlob(
  buffer: Buffer,
  filePath: string,
  options: GitDiffEncodingOptions | undefined,
  retainUtf8DiskSignature = false
): Promise<GitBlobReadResult> {
  const isBinary = isBinaryBuffer(buffer)
  // Encode previewable binaries for the renderer.
  const isPreviewableBinary = isImageOrPdfPreviewPath(filePath)
  const inspectLegacy =
    options &&
    (options.guessFileEncoding !== false ||
      (options.fileEncoding && options.fileEncoding !== 'utf8'))
  const decoded = options
    ? ((await decodeGitDiffUtf16Text(
        buffer,
        options.fileEncoding,
        isBinary && !isPreviewableBinary
      )) ??
      (!isBinary && inspectLegacy ? await decodeLegacyGitDiffText(buffer, options) : undefined))
    : undefined
  if (decoded !== undefined) {
    return {
      content: decoded,
      isBinary: false,
      exists: true,
      // Saves compare original disk bytes, and oversized diffs won't need a signature.
      ...(retainUtf8DiskSignature ? { utf8DiskSignature: () => diskSignatureOfUtf8(buffer) } : {})
    }
  }
  return {
    content: isBinary
      ? isPreviewableBinary
        ? buffer.toString('base64')
        : ''
      : buffer.toString('utf-8'),
    isBinary,
    exists: true
  }
}
