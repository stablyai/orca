import { dirname, join } from 'node:path'
import { lstat } from './asar-transparent-fs'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import {
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError
} from '../../shared/worktree/removal/removal'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { parseWslPath } from '../wsl/filesystem/unc-path-access'
import {
  findBlockingDirectoryProcesses,
  formatBlockingDirectoryProcesses
} from './blocking-directory-processes'

const PROCESS_INSPECTION_ERROR_CODES = new Set(['ENOTEMPTY', 'EBUSY', 'EPERM'])
const GIT_BUSY_REMOVAL_MESSAGE_RE =
  /directory not empty|device or resource busy|operation not permitted|permission denied/i

function shouldInspectBlockingProcesses(code: string | undefined): boolean {
  return (
    code !== undefined &&
    (PROCESS_INSPECTION_ERROR_CODES.has(code) ||
      (process.platform === 'win32' && code === 'EACCES'))
  )
}

function extractErrorPath(error: unknown): string | undefined {
  return error instanceof Error && 'path' in error && typeof error.path === 'string'
    ? error.path
    : undefined
}

// Failed-delete rows show this message; name the blocking file instead of Node's error text.
export function describeRemovalFailure(error: unknown, blockingProcesses?: string): unknown {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  const path = error instanceof Error && 'path' in error ? error.path : undefined
  if (path === undefined || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) {
    return error
  }
  const file = stripWin32LongPathPrefix(String(path))
  const syscall = error instanceof Error && 'syscall' in error ? error.syscall : undefined
  return Object.assign(
    new Error(removalFailureMessage(code, file, syscall, blockingProcesses), { cause: error }),
    {
      code,
      path: file
    }
  )
}

export async function describeRemovalFailureWithProcesses(
  error: unknown,
  targetPath: string,
  signal?: AbortSignal
): Promise<unknown> {
  const code =
    error instanceof Error && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
  if (!shouldInspectBlockingProcesses(code)) {
    return describeRemovalFailure(error)
  }
  const rawPath = extractErrorPath(error)
  const processes = await findBlockingDirectoryProcesses(targetPath, {
    signal,
    ...(rawPath ? { hintPath: rawPath } : {})
  })
  const formatted = formatBlockingDirectoryProcesses(processes)
  if (code === 'ENOTEMPTY') {
    if (!formatted || !(error instanceof Error)) {
      return error
    }
    const errorPath = 'path' in error ? error.path : undefined
    return Object.assign(
      new Error(`${error.message}. Processes still running in this folder: ${formatted}.`, {
        cause: error
      }),
      {
        code,
        ...(errorPath !== undefined ? { path: errorPath } : {})
      }
    )
  }
  const errorWithPath =
    rawPath === undefined && error instanceof Error
      ? Object.assign(new Error(error.message, { cause: error }), {
          code,
          path: targetPath,
          ...('syscall' in error ? { syscall: error.syscall } : {})
        })
      : error
  return describeRemovalFailure(errorWithPath, formatted)
}

export async function handleCheckoutRemovalFailure(
  root: string,
  targetPath: string,
  error: unknown,
  markerlessRmdir: boolean,
  verifyRoot: () => Promise<boolean>,
  signal?: AbortSignal,
  identifyBlockingProcesses = true
): Promise<void> {
  if (markerlessRmdir && getErrorCode(error) === 'ENOTEMPTY') {
    const hasMarker = await lstat(join(root, '.git')).then(
      () => true,
      (statError: unknown) => {
        const statCode = getErrorCode(statError)
        if (statCode === 'ENOENT' || statCode === 'ENOTDIR') {
          return false
        }
        throw statError
      }
    )
    if (hasMarker) {
      throw differentCheckoutAtPathError(targetPath)
    }
    if (!(await verifyRoot())) {
      return
    }
    throw identifyBlockingProcesses
      ? await describeNonEmptyLeftoverFailure(targetPath, error, signal)
      : buildNonEmptyLeftoverError(targetPath, error)
  }
  throw identifyBlockingProcesses
    ? await describeRemovalFailureWithProcesses(error, targetPath, signal)
    : describeRemovalFailure(error)
}

export async function describeNonEmptyLeftoverFailure(
  targetPath: string,
  cause: unknown,
  signal?: AbortSignal
): Promise<Error> {
  const hintPath = extractErrorPath(cause)
  return buildNonEmptyLeftoverError(
    targetPath,
    cause,
    formatBlockingDirectoryProcesses(
      await findBlockingDirectoryProcesses(targetPath, {
        signal,
        ...(hintPath ? { hintPath } : {})
      })
    )
  )
}

function buildNonEmptyLeftoverError(
  targetPath: string,
  cause: unknown,
  blockingProcesses?: string
): Error {
  const message = blockingProcesses
    ? `${targetPath} is no longer a Git worktree and files remain. Processes still running in this folder: ${blockingProcesses}. Stop them or remove the remaining folder yourself, then retry deletion to finish cleanup.`
    : `${targetPath} is no longer a Git worktree and files remain (another process may still be writing to it). Stop any process using this folder or remove the remaining folder yourself, then retry deletion to finish cleanup.`
  return Object.assign(new Error(message, { cause }), { code: 'ENOTEMPTY', path: targetPath })
}

/** Enrich a failed `git worktree remove` busy/non-empty error with live external process holders. */
export async function enrichGitRemovalBusyError(
  targetPath: string,
  error: unknown,
  options: { signal?: AbortSignal; wslDistro?: string } = {}
): Promise<unknown> {
  if (
    options.signal?.aborted ||
    options.wslDistro ||
    parseWslPath(targetPath) ||
    error instanceof CheckoutIdentityRefusal ||
    !(error instanceof Error)
  ) {
    return error
  }
  const rawCode = 'code' in error ? error.code : undefined
  const code = getErrorCode(error)
  const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr.trim() : ''
  const stdout = 'stdout' in error && typeof error.stdout === 'string' ? error.stdout : undefined
  const detail = stderr || error.message
  const isDeferredLeftover = code === 'ENOTEMPTY' && detail.includes('is no longer a Git worktree')
  if (
    detail.includes('Processes still running in this folder:') ||
    (!isDeferredLeftover &&
      !shouldInspectBlockingProcesses(code) &&
      !GIT_BUSY_REMOVAL_MESSAGE_RE.test(detail))
  ) {
    return error
  }
  const hintPath = extractErrorPath(error)
  const formatted = formatBlockingDirectoryProcesses(
    await findBlockingDirectoryProcesses(targetPath, {
      signal: options.signal,
      ...(hintPath ? { hintPath } : {})
    })
  )
  if (!formatted) {
    return error
  }
  if (isDeferredLeftover) {
    return buildNonEmptyLeftoverError(targetPath, error, formatted)
  }
  const enrichedDetail = `${detail} Processes still running in this folder: ${formatted}.`
  return Object.assign(new Error(enrichedDetail, { cause: error }), {
    ...(rawCode !== undefined ? { code: rawCode } : {}),
    ...(stderr ? { stderr: enrichedDetail } : {}),
    ...(stdout !== undefined ? { stdout } : {})
  })
}

function removalFailureMessage(
  code: string,
  file: string,
  syscall: unknown,
  blockingProcesses?: string
): string {
  const processSentence = blockingProcesses
    ? ` Processes still running in this folder: ${blockingProcesses}.`
    : ''
  if (code === 'EBUSY') {
    return `${file} is open in another program.${processSentence} Close that program and delete again.`
  }
  if (process.platform === 'win32') {
    return `${file} could not be deleted; it may be read-only or open in another program.${processSentence} Close any program using it and delete again.`
  }
  if (code === 'EPERM') {
    // POSIX EPERM: an immutable flag, or a sticky-bit folder entry owned by another user.
    return `${file} could not be deleted; it may be locked or owned by another user.${processSentence} Unlock it or change its owner, then delete again.`
  }
  const folder = blockingFolder(file, syscall)
  if (folder === undefined) {
    return `${file} could not be deleted: permission denied. Check the owner and permissions of it and its folders, then delete again.`
  }
  return `${file} could not be deleted: you do not have permission to change ${folder} (it may be owned by another user). Change its owner or permissions, then delete again.`
}

// POSIX EACCES: unlink/rmdir need write access to the containing folder, lstat needs search access to it,
// and listing needs read access to the folder itself. Other syscalls do not identify a folder.
function blockingFolder(file: string, syscall: unknown): string | undefined {
  if (syscall === 'scandir') {
    return file
  }
  if (syscall === 'unlink' || syscall === 'rmdir' || syscall === 'lstat') {
    return dirname(file)
  }
  return undefined
}
