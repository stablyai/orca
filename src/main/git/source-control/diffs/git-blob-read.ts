import { lstat, readFile, readlink, realpath } from 'node:fs/promises'
import { dirname, sep } from 'node:path'
import { isBinaryBuffer } from '../../../../shared/file-preview/binary-buffer'
import { isMissingGitBlobPath } from '../../../../shared/git/diff/git-blob-absence'
import { readGitCommandFailureStderr } from '../../../../shared/git/commands/git-command-failure-text'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsyncBuffer } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { MAX_GIT_SHOW_BYTES } from '../git-show-max-bytes'
import { gitReportedPath, literalPathspec } from '../git-pathspec'
import { hasTextconvDriver, isImageOrPdfPreviewPath } from './textconv-driver'
import type { GitDiffEncodingOptions } from '../../../../shared/git/diff/git-diff-encoding'
import { diskSignatureOfUtf8 } from '../../../filesystem/local-file-io/utf8-disk-signature'
import { decodeGitDiffUtf16Text, decodeLegacyGitDiffText } from './git-diff-text-encoding'
import { tryReadGitBlobFromBatchPool } from './git-cat-file-batch-pool'
import { subprojectCommitText } from '../submodules/submodule-gitlink-oid'

export type GitDiffReadOptions = GitRuntimeOptions & GitDiffEncodingOptions

export type GitBlobReadResult = {
  content: string
  isBinary: boolean
  exists: boolean
  utf8DiskSignature?: () => Promise<string>
  /** Unknown presence: never cache a diff whose empty side came from an incomplete read. */
  failed?: boolean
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
  conversion: GitBlobConversion | undefined
): Promise<GitBlobReadResult> {
  // Blob specs need '/', but only Windows and WSL treat '\\' as a separator.
  const gitPath = gitReportedPath(filePath, worktreePath, options)
  // Peeling reads the tree, so "path does not exist in <rev>" cannot come from a missing commit.
  const rev = oid === undefined ? undefined : `${oid}^{tree}`
  const spec = `${rev ?? ''}:${gitPath}`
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
        failed: !(await verifyMissingBlobPath(error, worktreePath, gitPath, options, rev))
      }
    }
  }
  if (selectedConversion.mode === 'raw') {
    return bufferToBlob(raw, filePath, undefined)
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
      `fatal: Not a valid object name ${rev ?? ''}:${gitPath}` ||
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
  options: GitDiffEncodingOptions = {},
  containWithin?: string
): Promise<GitBlobReadResult> {
  if (containWithin) {
    await assertCanonicalParentWithin(filePath, containWithin)
  }
  let fileStat
  try {
    // lstat, not stat: Git stores a symlink as the link text itself, so following it here would
    // report the target's contents and make an unchanged link look modified.
    fileStat = await lstat(filePath)
  } catch (error) {
    // Only ENOENT proves deletion; other stat errors leave presence unknown.
    const missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
    return { content: '', isBinary: false, exists: !missing, ...(missing ? {} : { failed: true }) }
  }
  if (fileStat.isSymbolicLink()) {
    try {
      return await bufferToBlob(Buffer.from(await readlink(filePath)), filePath, options, true)
    } catch {
      return { content: '', isBinary: false, exists: true, failed: true }
    }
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

/**
 * Refuse a read whose parent directory resolves outside the worktree: the leaf `lstat` below keeps a
 * symlink's own text, but a symlinked ancestor (`escape/secret.txt`) would otherwise read outside.
 * A missing parent is left to `lstat`, which reports the file as deleted.
 */
async function assertCanonicalParentWithin(filePath: string, root: string): Promise<void> {
  let realParent: string
  let realRoot: string
  try {
    ;[realParent, realRoot] = await Promise.all([realpath(dirname(filePath)), realpath(root)])
  } catch {
    return
  }
  const prefix = realRoot.endsWith(sep) ? realRoot : `${realRoot}${sep}`
  if (realParent !== realRoot && !realParent.startsWith(prefix)) {
    throw new Error('path leaves the workspace')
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
