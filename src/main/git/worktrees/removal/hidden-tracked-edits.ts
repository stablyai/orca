import { createHash } from 'node:crypto'
import { lstat, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isFileMissing } from '#shared/errors/errno-code'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isGitUsageExitError } from '../../../../shared/git/commands/git-command-failure-text'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { wslGitDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'

// Forced submodule removal has a per-checkout count limit in addition to the shared byte caps.
const MAX_FLAGGED_FILES = 500
// A non-collapsed sparse index can list many skipped files that do not exist on disk.
const MAX_FLAGGED_INDEX_BYTES = 32 * 1024 * 1024
const MAX_HASHED_BYTES = 32 * 1024 * 1024
// hash-object --stdin-paths cannot take a raw newline or leading quote.
const UNHASHABLE_PATH = /^"|[\r\n]/

type FlaggedEntry = { mode: string; oid: string }

// `ls-files -v --stage`: skip-worktree (S) or assume-unchanged (lowercase), excluding gitlinks and sparse directories.
export function isHiddenTrackedFile(record: string): boolean {
  return /^[Sa-z] 1[02]/.test(record)
}

/**
 * Tracked files edited behind skip-worktree or assume-unchanged, which `git status` omits.
 * Warnings are best effort. Cleanup and forced submodule removal need proof that the scan completed.
 */
export async function listHiddenTrackedEdits(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  deadlineMs: number,
  mode: 'best-effort' | 'cleanup' | 'require-complete' = 'best-effort'
): Promise<{ paths: string[]; complete: boolean }> {
  const required = mode !== 'best-effort'
  let complete = true
  const signal = abortSignalWithTimeout(options.signal, deadlineMs)
  const execution = {
    cwd: worktreePath,
    wslDistro: options.wslDistro,
    admissionTier: options.admissionTier ?? 'background',
    preferWslDirectGit: true,
    signal
  } as const
  const compareMode = createRegularFileModeCheck(execution, mode === 'cleanup')
  const read = async (expandSparse = false): Promise<string[]> => {
    const listFlagged = async (args: string[]): Promise<Map<string, FlaggedEntry> | null> => {
      const flagged = new Map<string, FlaggedEntry>()
      let remaining = MAX_FLAGGED_INDEX_BYTES
      let carry = ''
      const { stoppedEarly } = await gitStreamStdout(args, {
        ...execution,
        // Git lists every tracked file here; only the flagged ones are kept and limited.
        maxBuffer: Number.MAX_SAFE_INTEGER,
        maxStderrBuffer: 64 * 1024,
        onStdout: (chunk) => {
          const records = (carry + chunk).split('\0')
          carry = records.pop() ?? ''
          for (const record of records) {
            if (
              !isHiddenTrackedFile(record) &&
              !(mode === 'cleanup' && /^[Ss] 040000 /.test(record))
            ) {
              continue
            }
            const match = /^. (\d{6}) ([\da-f]+) 0\t([\s\S]+)$/.exec(record)
            if (
              !match ||
              match[3].includes('\uFFFD') ||
              (mode === 'require-complete' && UNHASHABLE_PATH.test(match[3]))
            ) {
              if (required) {
                throw new Error('Cannot verify a hidden tracked path')
              }
              complete = false
            }
            if (match) {
              flagged.set(match[3], { mode: match[1], oid: match[2] })
              remaining -= Buffer.byteLength(record) + 1
              if (remaining < 0) {
                return true
              }
            }
          }
          return false
        }
      })
      return stoppedEarly || carry ? null : flagged
    }
    const flagged = await listWorktreeIndex(execution, expandSparse, listFlagged)
    if (!flagged) {
      throw new Error('Incomplete hidden file listing')
    }
    let present = 0
    let bytes = 0
    let edited: string[] = []
    const inspect = (fullPath: string) =>
      lstat(fullPath).catch((error: unknown) => {
        const missing = mode === 'cleanup' ? isFileMissing(error) : isDefinitiveAbsence(error)
        if (!missing) {
          if (required) {
            throw error
          }
          complete = false
        }
        return null
      })
    // Git groups paths by directory. An absent ancestor excludes the entire sparse subtree.
    let parent = ''
    let excluded = ''
    for (const [path, entry] of flagged) {
      signal.throwIfAborted()
      if (mode === 'cleanup') {
        if (excluded && path.startsWith(excluded)) {
          continue
        }
        excluded = ''
        const start = path.startsWith(parent) ? parent.length : 0
        for (let i = path.indexOf('/', start); i >= 0; i = path.indexOf('/', i + 1)) {
          signal.throwIfAborted()
          const info = await inspect(join(worktreePath, path.slice(0, i)))
          signal.throwIfAborted()
          if (!info) {
            excluded = path.slice(0, i + 1)
            break
          }
          if (!info.isDirectory()) {
            return [path]
          }
          parent = path.slice(0, i + 1)
        }
        if (excluded) {
          continue
        }
        // sparse.expectFilesOutsideOfPatterns can keep a populated directory collapsed.
        if (entry.mode === '040000') {
          if (expandSparse) {
            throw new Error('Incomplete sparse file listing')
          }
          return read(true)
        }
      }
      const fullPath = join(worktreePath, path)
      const info = await inspect(fullPath)
      if (!info) {
        continue
      }
      if (required) {
        if (
          (mode === 'require-complete' && ++present > MAX_FLAGGED_FILES) ||
          bytes + info.size > MAX_HASHED_BYTES ||
          UNHASHABLE_PATH.test(path)
        ) {
          throw new Error('Cannot verify hidden files within removal limits')
        }
        if (info.isSymbolicLink() && entry.mode === '120000') {
          // Hash the link text Git stores, even for a dangling link. Never open its target.
          signal.throwIfAborted()
          const target = await readlink(fullPath, { encoding: 'buffer' })
          const hash = createHash(entry.oid.length === 64 ? 'sha256' : 'sha1')
          if (hash.update(`blob ${target.length}\0`).update(target).digest('hex') !== entry.oid) {
            return [path]
          }
          bytes += target.length
          continue
        }
        if (!info.isFile()) {
          return [path]
        }
        const result = await compareMode(entry.mode, info.mode)
        if (result === 'changed') {
          return [path]
        }
        if (result === 'unknown') {
          complete = false
        }
      }
      if (info.isFile()) {
        if (bytes + info.size > MAX_HASHED_BYTES || UNHASHABLE_PATH.test(path)) {
          complete = false
          continue
        }
        bytes += info.size
        edited.push(path)
      }
    }
    // Files stored unnormalized (CRLF) match only without filters.
    for (const filterArgs of [['--no-filters'], []]) {
      if (edited.length === 0) {
        break
      }
      const { stdout } = await gitExecFileAsync(['hash-object', ...filterArgs, '--stdin-paths'], {
        ...execution,
        stdin: `${edited.join('\n')}\n`
      })
      const trimmed = stdout.trim()
      const oids = trimmed ? trimmed.split(/\r?\n/) : []
      if (oids.length !== edited.length) {
        throw new Error('Incomplete hidden file comparison')
      }
      edited = edited.filter((path, index) => oids[index].trim() !== flagged.get(path)?.oid)
      // With core.symlinks=false, Git stores link text in a regular file without clean filters.
      const changedLink = required && edited.find((path) => flagged.get(path)?.mode === '120000')
      if (changedLink) {
        return [changedLink]
      }
    }
    return edited
  }
  try {
    return { paths: await waitForPromiseWithSignal(read(), signal), complete }
  } catch (error) {
    if (mode === 'require-complete' || options.signal?.aborted) {
      throw error
    }
    return { paths: [], complete: false }
  }
}

// Git 2.35+ can leave sparse directories collapsed until one is found on disk.
function listWorktreeIndex<T>(
  execution: GitExecOptions,
  expandSparse: boolean,
  list: (args: string[]) => Promise<T>
): Promise<T> {
  const expanded = () => list(['ls-files', '-v', '--stage', '-z'])
  if (expandSparse) {
    return expanded()
  }
  return withLocalGitCapabilityCacheForExecution(execution, (capabilities) =>
    capabilities.runWithFallback(
      'ls-files-sparse',
      () => list(['ls-files', '--sparse', '-v', '--stage', '-z']),
      expanded,
      isGitUsageExitError
    )
  )
}

function createRegularFileModeCheck(execution: GitExecOptions, cleanup: boolean) {
  const enabled = async (key: string) => {
    const { stdout } = await gitExecFileAsync(
      ['config', '--bool', '--get', '--default=true', key],
      execution
    )
    return stdout.trim() !== 'false'
  }
  let fileMode: boolean | undefined
  let symlinks: boolean | undefined
  let wsl: boolean | undefined
  return async (indexMode: string, mode: number): Promise<'same' | 'changed' | 'unknown'> => {
    if (indexMode === '120000') {
      symlinks ??= await enabled('core.symlinks')
      return symlinks ? 'changed' : 'same'
    }
    // Windows synthesizes file modes and cannot prove the guest executable bit.
    wsl ??= cleanup && Boolean(execution.wslDistro || wslGitDistroForPath(execution.cwd))
    if (!wsl && Boolean(mode & 0o100) === (indexMode === '100755')) {
      return 'same'
    }
    fileMode ??= await enabled('core.fileMode')
    if (!fileMode) {
      return 'same'
    }
    return wsl ? 'unknown' : 'changed'
  }
}
