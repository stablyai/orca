import { readFile, stat } from 'node:fs/promises'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import { isMissingGitBlobPath } from '../../../../shared/git/diff/git-blob-absence'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'
import { GIT_READ_TIMEOUT_MS } from '../../../../shared/git/commands/git-command-timeout'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { hasTextconvDriver, isImageOrPdfPreviewPath } from './textconv-driver'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { diskSignatureOfUtf8 } from '../../../filesystem/local-file-io/utf8-disk-signature'
import { decodeGitDiffUtf16Text, decodeLegacyGitDiffText } from './git-diff-text-encoding'
import { resolveGitLfsPreview } from './git-lfs-preview'

export type GitDiffReadOptions = GitRuntimeOptions & GitDiffEncodingOptions

export type GitBlobReadResult = {
  content: string
  isBinary: boolean
  exists: boolean
  utf8DiskSignature?: () => Promise<string>
  /** Never cache a diff built from an incomplete blob read. */
  failed?: boolean
  unmerged?: boolean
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

export async function readUnstagedLeftBlob(
  worktreePath: string,
  filePath: string,
  options: GitDiffReadOptions = {},
  conversion?: BlobConversion
): Promise<GitBlobReadResult> {
  const indexBlob = await readGitBlobAtIndexPath(worktreePath, filePath, options, conversion)
  if (!indexBlob.unmerged && (indexBlob.exists || indexBlob.failed)) {
    return indexBlob
  }

  const headBlob = await readGitBlobAtOidPath(worktreePath, 'HEAD', filePath, options, conversion)
  return indexBlob.unmerged ? { ...headBlob, failed: true } : headBlob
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

async function readGitBlob(
  worktreePath: string,
  oid: string | undefined,
  filePath: string,
  options: GitDiffReadOptions,
  conversion: GitBlobConversion | undefined
): Promise<GitBlobReadResult> {
  // Blob specs need '/', but only Windows and WSL treat '\\' as a separator.
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  const spec = `${oid ?? ''}:${gitPath}`
  const readOptions = {
    ...gitReadOptionsForWorktree(worktreePath, options),
    maxBuffer: MAX_GIT_SHOW_BYTES
  }
  const selectedConversion = conversion ?? blobConversion(worktreePath, filePath, options)
  const previewImageOrPdf = selectedConversion.mode !== 'raw' && isImageOrPdfPreviewPath(filePath)
  let raw: Buffer
  try {
    // The raw read proves a blob is there: `cat-file --textconv` would print a tree listing.
    raw = (await gitExecFileAsyncBuffer(['cat-file', 'blob', '--', spec], readOptions)).stdout
  } catch (error) {
    if (isMaxBufferOverflowError(error)) {
      return TOO_LARGE_BLOB
    }
    if (
      previewImageOrPdf &&
      oid === undefined &&
      readGitCommandFailureStderr(error)?.split(/\r?\n/, 1)[0] ===
        `fatal: path '${gitPath}' is in the index, but not at stage 0`
    ) {
      return { content: '', isBinary: true, exists: true, failed: true, unmerged: true }
    }
    return {
      content: '',
      isBinary: false,
      exists: false,
      failed: !(await verifyMissingBlobPath(error, worktreePath, gitPath, options, oid))
    }
  }
  if (selectedConversion.mode === 'raw') {
    return bufferToBlob(raw, filePath, undefined)
  }
  if (previewImageOrPdf) {
    try {
      raw = await resolveGitLfsPreview(
        raw,
        gitPath,
        async (args, stdin) =>
          (
            await gitExecFileAsyncBuffer(args, {
              ...readOptions,
              stdin,
              timeout: GIT_READ_TIMEOUT_MS,
              useConfiguredSshCommandForNetwork: true,
              terminationBarrier: true
            })
          ).stdout
      )
    } catch (error) {
      if (isMaxBufferOverflowError(error)) {
        return TOO_LARGE_BLOB
      }
      return { content: '', isBinary: true, exists: true, failed: true }
    }
    return bufferToBlob(raw, filePath, options)
  }
  const { mode, hasDriver } = selectedConversion
  const retainUtf8DiskSignature = mode === 'checkout'
  if (!(await hasDriver)) {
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
  oid?: string
): Promise<boolean> {
  if (isMissingGitBlobPath(error, gitPath, oid)) {
    return true
  }
  if (
    typeof error !== 'object' ||
    error === null ||
    !('code' in error) ||
    error.code !== 128 ||
    readGitCommandFailureStderr(error)?.replace(/\r?\n$/, '') !==
      `fatal: Not a valid object name ${oid ?? ''}:${gitPath}` ||
    oid?.startsWith('-') ||
    options.signal?.aborted
  ) {
    return false
  }
  // Older cat-file omits path diagnostics; only an empty successful listing proves absence.
  try {
    const { stdout } = await gitExecFileAsyncBuffer(
      oid === undefined
        ? ['ls-files', '--stage', '-z', '--', literalPathspec(gitPath, worktreePath, options)]
        : ['ls-tree', '-z', oid, '--', literalPathspec(gitPath, worktreePath, options)],
      { ...gitReadOptionsForWorktree(worktreePath, options), maxBuffer: MAX_GIT_SHOW_BYTES }
    )
    return stdout.length === 0
  } catch {
    return false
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
