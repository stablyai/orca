import path from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import {
  assertSafeWslPosixPath,
  isPathInAnyMutableWorktree,
  type WorktreeRootBounds
} from './git-checkpoint-attributes-guard'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'

const MAX_SYMLINK_TARGET_BYTES = 64 * 1024
const LIST_TREE_MAX_BUFFER = 16 * 1024 * 1024

export type CommitTreeEntry = {
  mode: string
  type: string
  oid: string
  rawSize: string
  path: string
}

function parseLsTreeRecord(record: string): CommitTreeEntry | null {
  const tab = record.indexOf('\t')
  if (tab === -1) {
    return null
  }
  const entryPath = record.slice(tab + 1)
  const [mode = '', type = '', oid = '', rawSize = ''] = record.slice(0, tab).trim().split(/\s+/)
  if (!entryPath || !/^[0-9a-f]{40,64}$/.test(oid)) {
    return null
  }
  return { mode, type, oid, rawSize, path: entryPath }
}

export async function lookupCommitTreeEntry(
  topTarget: CheckpointGitTarget,
  commitOid: string,
  longPaths: readonly string[],
  relPath: string
): Promise<CommitTreeEntry | null> {
  const lsResult = await runCheckpointGit(
    topTarget,
    ['--literal-pathspecs', ...longPaths, 'ls-tree', '-l', '-z', commitOid, '--', relPath],
    { allowNonZeroExit: true }
  )
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect checkpoint core.attributesFile during restore.'
    )
  }
  for (const record of lsResult.stdout.split('\0')) {
    if (!record) {
      continue
    }
    const parsed = parseLsTreeRecord(record)
    if (parsed?.path === relPath) {
      return parsed
    }
  }
  return null
}

export async function lookupCommitTreeEntryCaseInsensitive(
  topTarget: CheckpointGitTarget,
  commitOid: string,
  longPaths: readonly string[],
  parentSegments: readonly string[],
  targetSegment: string
): Promise<CommitTreeEntry | null> {
  const parentPrefix = parentSegments.length > 0 ? `${parentSegments.join('/')}/` : ''
  const args = [
    '--literal-pathspecs',
    ...longPaths,
    'ls-tree',
    '-l',
    '-z',
    commitOid,
    ...(parentPrefix ? ['--', parentPrefix] : [])
  ]
  const lsResult = await runCheckpointGit(topTarget, args, {
    allowNonZeroExit: true,
    maxBuffer: LIST_TREE_MAX_BUFFER
  })
  if (lsResult.exitCode !== 0) {
    throw new Error(
      lsResult.stderr.trim() || 'Could not inspect checkpoint core.attributesFile during restore.'
    )
  }
  const loweredTarget = targetSegment.toLowerCase()
  let match: CommitTreeEntry | null = null
  for (const record of lsResult.stdout.split('\0')) {
    if (!record) {
      continue
    }
    const parsed = parseLsTreeRecord(record)
    if (!parsed || (parentPrefix && !parsed.path.startsWith(parentPrefix))) {
      continue
    }
    const baseName = parentPrefix ? parsed.path.slice(parentPrefix.length) : parsed.path
    if (baseName.includes('/') || baseName.toLowerCase() !== loweredTarget) {
      continue
    }
    if (match) {
      throw new Error(
        `Cannot restore checkpoint: ambiguous case-insensitive historical core.attributesFile path "${parsed.path}".`
      )
    }
    match = parsed
  }
  return match
}

export async function readCommitBlob(
  topTarget: CheckpointGitTarget,
  oid: string,
  wslDistro: string | undefined,
  maxBytes: number
): Promise<Buffer> {
  const blob = await gitExecFileAsyncBuffer(['cat-file', 'blob', oid], {
    cwd: topTarget.cwd,
    ...(wslDistro ? { wslDistro } : {}),
    ...(topTarget.signal ? { signal: topTarget.signal } : {}),
    ...(topTarget.timeoutMs !== undefined ? { timeout: topTarget.timeoutMs } : {}),
    maxBuffer: maxBytes + 1024,
    admissionTier: 'interactive'
  })
  return blob.stdout
}

export async function readCommitSymlinkTarget(
  topTarget: CheckpointGitTarget,
  entry: CommitTreeEntry,
  wslDistro: string | undefined
): Promise<string> {
  const size = Number(entry.rawSize)
  if (!Number.isFinite(size) || size < 0 || size > MAX_SYMLINK_TARGET_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: historical core.attributesFile symlink target exceeds ${MAX_SYMLINK_TARGET_BYTES} bytes.`
    )
  }
  const buf = await readCommitBlob(topTarget, entry.oid, wslDistro, MAX_SYMLINK_TARGET_BYTES)
  if (buf.length > MAX_SYMLINK_TARGET_BYTES) {
    throw new Error(
      `Cannot restore checkpoint: historical core.attributesFile symlink target exceeds ${MAX_SYMLINK_TARGET_BYTES} bytes.`
    )
  }
  if (buf.includes(0)) {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile symlink target contains a NUL byte.'
    )
  }
  const decoded = buf.toString('utf8')
  if (Buffer.compare(Buffer.from(decoded, 'utf8'), buf) !== 0) {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile symlink target is not valid UTF-8.'
    )
  }
  return decoded
}

export function isAbsoluteSymlinkTarget(rawTarget: string, wslDistro: string | undefined): boolean {
  if (rawTarget.startsWith('/')) {
    return true
  }
  return process.platform === 'win32' && !wslDistro && Boolean(path.win32.parse(rawTarget).root)
}

export function splitRelativeSymlinkTarget(
  rawTarget: string,
  wslDistro: string | undefined
): string[] {
  const isNativeWin32 = process.platform === 'win32' && !wslDistro
  const sepRe = isNativeWin32 ? /[\\/]+/ : /\/+/
  const parts = rawTarget.split(sepRe).filter((segment) => segment.length > 0)
  const hasTrailingSep = rawTarget.endsWith('/') || (isNativeWin32 && rawTarget.endsWith('\\'))
  if (hasTrailingSep && parts.length > 0) {
    parts.push('.')
  }
  return parts
}

function appendRawHostSegments(base: string, segments: readonly string[], sep: string): string {
  if (segments.length === 0) {
    return base
  }
  return `${base.endsWith(sep) ? base : `${base}${sep}`}${segments.join(sep)}`
}

function assertSafeWslTrailingSegments(segments: readonly string[], wslDistro: string): void {
  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      continue
    }
    assertSafeWslPosixPath(`/${segment}`, wslDistro, 'historical core.attributesFile')
  }
}

export function buildEscapedHostPath(input: {
  ownRoot: WorktreeRootBounds
  wslDistro: string | undefined
  absoluteTarget?: string
  relativeSegments?: readonly string[]
}): string {
  const trailing = input.relativeSegments ?? []
  if (input.absoluteTarget !== undefined) {
    if (input.wslDistro) {
      assertSafeWslPosixPath(
        input.absoluteTarget,
        input.wslDistro,
        'historical core.attributesFile symlink target'
      )
      assertSafeWslTrailingSegments(trailing, input.wslDistro)
      if (process.platform === 'win32') {
        return appendRawHostSegments(
          toWindowsWslUncPath(input.absoluteTarget, input.wslDistro),
          trailing,
          '\\'
        )
      }
      return appendRawHostSegments(input.absoluteTarget, trailing, '/')
    }
    return appendRawHostSegments(input.absoluteTarget, trailing, path.sep)
  }
  const remaining = [...trailing]
  const isWsl = Boolean(input.wslDistro)
  let base =
    isWsl && process.platform === 'win32'
      ? parseWslUncPath(input.ownRoot.realTopLevel)?.linuxPath
      : input.ownRoot.realTopLevel
  if (!base) {
    throw new Error(
      'Cannot restore checkpoint: could not map WSL worktree root for historical core.attributesFile.'
    )
  }
  const dirnameFn = isWsl ? path.posix.dirname : path.dirname
  while (remaining.length > 0 && (remaining[0] === '.' || remaining[0] === '..')) {
    if (remaining.shift() === '..') {
      base = dirnameFn(base)
    }
  }
  if (input.wslDistro) {
    assertSafeWslPosixPath(base, input.wslDistro, 'historical core.attributesFile')
    assertSafeWslTrailingSegments(remaining, input.wslDistro)
    return process.platform === 'win32'
      ? appendRawHostSegments(toWindowsWslUncPath(base, input.wslDistro), remaining, '\\')
      : appendRawHostSegments(base, remaining, '/')
  }
  return appendRawHostSegments(base, remaining, path.sep)
}

export function assertNotInExtraWorktree(
  ownRoot: WorktreeRootBounds,
  allRoots: readonly WorktreeRootBounds[],
  checkedPaths: readonly string[]
): void {
  if (
    allRoots.length > 1 &&
    checkedPaths.some(
      (p) => isPathInAnyMutableWorktree(allRoots, p) && !isPathInAnyMutableWorktree([ownRoot], p)
    )
  ) {
    throw new Error(
      'Cannot restore checkpoint: historical core.attributesFile symlink resolves into another mutable worktree.'
    )
  }
}

export async function readRepoIgnoreCase(topTarget: CheckpointGitTarget): Promise<boolean> {
  const res = await runCheckpointGit(topTarget, ['config', '--bool', '--get', 'core.ignorecase'], {
    allowNonZeroExit: true
  })
  return res.exitCode === 0 && res.stdout.trim() === 'true'
}

export async function isIgnoredInWorktree(
  topTarget: CheckpointGitTarget,
  relPath: string
): Promise<boolean> {
  const safePath = relPath.startsWith(':') ? `./${relPath}` : relPath
  const result = await runCheckpointGit(
    topTarget,
    ['check-ignore', '--no-index', '-z', '--stdin'],
    {
      stdin: `${safePath}\0`,
      allowNonZeroExit: true
    }
  )
  if (result.exitCode > 1) {
    throw new Error(
      result.stderr.trim() ||
        `Could not check ignore status for historical core.attributesFile path "${relPath}".`
    )
  }
  return result.exitCode === 0 && result.stdout.split('\0').some((entry) => entry.length > 0)
}
