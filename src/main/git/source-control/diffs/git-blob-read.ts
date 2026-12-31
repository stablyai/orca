import { lstat, readFile } from 'node:fs/promises'
import { iterateNulDelimitedFields } from '#shared/git/commands/nul-delimited-fields'
import { isShowRefNoMatchError } from '#shared/git/refs/git-show-ref-no-match'
import { filePreviewForPath, isRasterImageOrPdfPath } from '#shared/file-preview/file-preview-kind'
import { hasPdfHeader, isBinaryBuffer } from '#shared/file-preview/binary-buffer'
import { isMissingGitBlobPath } from '#shared/git/diff/git-blob-absence'
import { readGitCommandFailureStderr } from '#shared/git/commands/git-command-failure-text'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { parseGitLfsPointer } from '../../objects/git-lfs-pointer'
import { readCachedLfsPreview } from './git-lfs-image'
import { gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { hasTextconvDriver, isImageOrPdfPreviewPath } from './textconv-driver'
import type { GitDiffEncodingOptions } from '#shared/git/diff/git-diff-encoding'
import { readModifiedDiskBaseline, type ModifiedDiskBaseline } from './modified-disk-baseline'
import {
  decodeGitDiffTextAs,
  decodeGitDiffUtf16Text,
  decodeLegacyGitDiffText,
  type LegacyGitDiffText
} from './git-diff-text-encoding'
import { tryReadGitBlobFromBatchPool } from './git-cat-file-batch-pool'
import { readWorkingTreeSymlink } from './git-symlink-blob-read'
import { workingTreeReadFailure } from './working-tree-read-failure'
import { subprojectCommitText } from '../submodules/submodule-gitlink-oid'

export type GitDiffContentOptions = GitDiffEncodingOptions & {
  maxContentBytes?: number
  stagedInSubmodule?: boolean
}
export type GitDiffReadOptions = GitRuntimeOptions & GitDiffContentOptions

export type GitBlobReadResult = {
  content: string
  isBinary: boolean
  exists: boolean
  /** Working directories remain distinct from absent paths for nested gitlinks. */
  isDirectory?: boolean
  diskBaseline?: () => Promise<ModifiedDiskBaseline>
  /** Unknown presence: never cache a diff whose empty side came from an incomplete read. */
  failed?: boolean
  /** Fetching or pruning an object changes the preview without changing the index or HEAD. */
  lfsPointer?: string
  /** Past MAX_GIT_SHOW_BYTES: left unread and reported binary, so older diff readers stay safe. */
  tooLarge?: boolean
  /** Set for text in an encoding older than Unicode, so the two sides of a diff can agree on one. */
  legacy?: LegacyGitDiffText & { decodeAs: (encoding: string) => Promise<string | undefined> }
  /** Working-tree symlink whose content is the link target path rather than an editable file. */
  isSymlink?: boolean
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
  conversion?: BlobConversion
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, undefined, filePath, options, conversion)
}

export function readGitBlobAtOidPath(
  worktreePath: string,
  oid: string,
  filePath: string,
  options: GitDiffReadOptions = {},
  conversion?: GitBlobConversion
): Promise<GitBlobReadResult> {
  return readGitBlob(worktreePath, oid, filePath, options, conversion)
}

export class UnreadableGitBlobError extends Error {
  constructor(filePath: string, oid: string) {
    super(`Git could not read ${filePath} at ${oid.slice(0, 7)}.`)
  }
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
  const entry = await readDiffEntry(worktreePath, oid, filePath, options)
  if (entry?.type === 'commit') {
    return { content: subprojectCommitText(entry.oid), isBinary: false, exists: true }
  }
  if (entry?.type === 'tree') {
    return blob
  }
  options.signal?.throwIfAborted()
  throw new UnreadableGitBlobError(filePath, oid)
}

export async function hasUnbornHead(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  try {
    await gitExecFileAsyncBuffer(
      ['rev-parse', '--verify', '--quiet', 'HEAD'],
      gitReadOptionsForWorktree(worktreePath, options)
    )
    return false
  } catch (error) {
    options.signal?.throwIfAborted()
    return isShowRefNoMatchError(error)
  }
}

/** The index can also list unmerged stages or files below a directory. */
export async function readDiffEntry(
  worktreePath: string,
  oid: string | undefined,
  filePath: string,
  options: GitRuntimeOptions,
  purpose: 'probe' | 'preview' = 'probe'
): Promise<{ type: string; oid: string } | { type: 'unmerged' } | undefined> {
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const stdout = await listPathEntry(
    worktreePath,
    oid,
    gitPath,
    options,
    // A fallback probe follows a blob read that already tried any partial-clone fetch.
    purpose === 'probe' ? offlineGitEnv() : undefined
  )
  if (!stdout && purpose === 'preview') {
    options.signal?.throwIfAborted()
    if (oid === 'HEAD' && (await hasUnbornHead(worktreePath, options))) {
      return undefined
    }
    throw new UnreadableGitBlobError(filePath, oid ?? 'index')
  }
  if (oid === undefined) {
    const rows = stdout?.toString('utf8')
    const entry = rows?.match(/^(\d+) ([0-9a-f]+) 0\t([^\0]+)\0$/)
    if (!entry && purpose === 'preview' && rows) {
      for (const row of iterateNulDelimitedFields(rows)) {
        if (row.match(/^160000 [0-9a-f]+ [123]\t([\s\S]*)$/)?.[1] === gitPath) {
          return { type: 'unmerged' }
        }
      }
    }
    return entry?.[3] === gitPath
      ? { type: entry[1] === '160000' ? 'commit' : 'blob', oid: entry[2] }
      : undefined
  }
  // `<mode> SP <type> SP <oid> TAB <path>`
  const match = stdout?.toString('utf8').match(/^\d+ (\w+) ([0-9a-f]+)\t/)
  return match ? { type: match[1], oid: match[2] } : undefined
}

async function readGitBlob(
  worktreePath: string,
  oid: string | undefined,
  filePath: string,
  options: GitDiffReadOptions,
  conversion: GitBlobConversion | undefined
): Promise<GitBlobReadResult> {
  // Blob specs need '/', but only Windows and WSL treat '\\' as a separator.
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  // Peeling reads the tree, so "path does not exist in <rev>" cannot come from a missing commit.
  const rev = oid === undefined ? undefined : `${oid}^{tree}`
  // Without the stage, Git reads a file named '1:a' as stage 1 of 'a'.
  const spec = `${rev ?? ':0'}:${gitPath}`
  const readOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    maxBuffer: MAX_GIT_SHOW_BYTES
  }
  const selectedConversion = conversion ?? blobConversion(worktreePath, filePath, options)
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
  let raw = batched.kind === 'blob' ? batched.buffer : null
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
        failed: !(await verifyMissingBlobPath(error, worktreePath, gitPath, options, rev))
      }
    }
  }
  if (selectedConversion.mode === 'raw') {
    return bufferToBlob(raw, filePath, undefined)
  }
  const { mode, hasDriver } = selectedConversion
  const retainUtf8DiskSignature = mode === 'checkout'
  const useDriver = await hasDriver
  const pointer = !useDriver && isRasterImageOrPdfPath(filePath) ? parseGitLfsPointer(raw) : null
  if (
    pointer &&
    !pointer.hasExtensions &&
    pointer.size > 0n &&
    pointer.size <= MAX_GIT_SHOW_BYTES
  ) {
    const fallback = await bufferToBlob(raw, filePath, options, retainUtf8DiskSignature)
    const maxBytes = options.maxContentBytes
    const kind = filePreviewForPath(filePath)?.kind === 'pdf' ? 'pdf' : 'image'
    const preview =
      maxBytes === undefined || 4 * Math.ceil(Number(pointer.size) / 3) <= maxBytes
        ? await readCachedLfsPreview(worktreePath, pointer, kind, options)
        : null
    return {
      ...fallback,
      lfsPointer: fallback.content,
      ...(preview ? { content: preview.toString('base64'), isBinary: true } : {})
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

async function verifyMissingBlobPath(
  error: unknown,
  worktreePath: string,
  gitPath: string,
  options: GitRuntimeOptions,
  rev?: string
): Promise<boolean> {
  if (isMissingGitBlobPath(error, gitPath, rev)) {
    return true
  }
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    error.code !== 128 ||
    readGitCommandFailureStderr(error)?.replace(/\r?\n$/, '') !==
      `fatal: Not a valid object name ${rev ?? ':0'}:${gitPath}` ||
    options.signal?.aborted
  ) {
    return false
  }
  // Older cat-file omits path diagnostics; only an empty successful listing proves absence.
  return (await listPathEntry(worktreePath, rev, gitPath, options))?.length === 0
}

/** The index entry (no `rev`) or tree entry at `gitPath`; undefined when Git could not list it. */
async function listPathEntry(
  worktreePath: string,
  rev: string | undefined,
  gitPath: string,
  options: GitRuntimeOptions,
  env?: NodeJS.ProcessEnv
): Promise<Buffer | undefined> {
  if (rev?.startsWith('-')) {
    return undefined
  }
  const pathspec = literalPathspec(gitPath, worktreePath, options)
  try {
    const { stdout } = await gitExecFileAsyncBuffer(
      rev === undefined
        ? ['ls-files', '--stage', '-z', '--', pathspec]
        : ['ls-tree', '-z', rev, '--', pathspec],
      { ...gitReadOptionsForWorktree(worktreePath, options), env, maxBuffer: MAX_GIT_SHOW_BYTES }
    )
    return stdout
  } catch {
    return undefined
  }
}

export async function readWorkingTreeFile(
  filePath: string,
  options: GitDiffEncodingOptions = {}
): Promise<GitBlobReadResult> {
  let fileStat
  try {
    fileStat = await lstat(filePath)
  } catch (error) {
    return workingTreeReadFailure(error)
  }
  if (!fileStat.isFile()) {
    return fileStat.isSymbolicLink()
      ? readWorkingTreeSymlink(filePath)
      : { content: '', isBinary: false, exists: false, isDirectory: fileStat.isDirectory() }
  }
  if (fileStat.size > MAX_GIT_SHOW_BYTES) {
    // Mirror the Git buffer cap so filesystem reads cannot load huge assets.
    return TOO_LARGE_BLOB
  }
  try {
    const buffer = await readFile(filePath)
    return await bufferToBlob(buffer, filePath, options, true)
  } catch (error) {
    return workingTreeReadFailure(error)
  }
}

async function bufferToBlob(
  buffer: Buffer,
  filePath: string,
  options: GitDiffEncodingOptions | undefined,
  retainUtf8DiskSignature = false
): Promise<GitBlobReadResult> {
  // Encode previewable binaries for the renderer.
  const isPreviewableBinary = isImageOrPdfPreviewPath(filePath)
  // A PDF may hold no early NUL; only preview paths, so text starting with %PDF- stays text.
  const isBinary = isBinaryBuffer(buffer) || (isPreviewableBinary && hasPdfHeader(buffer))
  const inspectLegacy =
    options &&
    (options.guessFileEncoding !== false ||
      (options.fileEncoding && options.fileEncoding !== 'utf8'))
  const utf16 =
    options &&
    (await decodeGitDiffUtf16Text(buffer, options.fileEncoding, isBinary && !isPreviewableBinary))
  const legacy =
    utf16 === undefined && !isBinary && inspectLegacy
      ? await decodeLegacyGitDiffText(buffer, options)
      : undefined
  const agreeable = legacy && {
    legacy: { ...legacy, decodeAs: (encoding: string) => decodeGitDiffTextAs(buffer, encoding) }
  }
  // Saves compare original disk bytes, and oversized diffs won't need a signature.
  const baseline = retainUtf8DiskSignature && {
    diskBaseline: () => readModifiedDiskBaseline(buffer)
  }
  const decoded = utf16 ?? legacy?.text
  if (decoded !== undefined) {
    return {
      content: decoded,
      isBinary: false,
      exists: true,
      ...agreeable,
      ...baseline
    }
  }
  return {
    content: isBinary
      ? isPreviewableBinary
        ? buffer.toString('base64')
        : ''
      : buffer.toString('utf-8'),
    isBinary,
    exists: true,
    ...agreeable,
    ...(legacy && baseline)
  }
}
