import { createHash, randomUUID } from 'node:crypto'
import { lstat, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isGitUsageExitError } from '../../../../shared/git/commands/git-command-failure-text'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitExecOptions } from '../../command-runner/git-exec-options'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'
import { withoutLegacyGitConfigEnv } from '../../refs/maintenance/repo-pack-repack-config'

// People hide a few files by hand; more flags than this come from sparse checkouts or core.ignorestat.
const MAX_FLAGGED_FILES = 500
// A non-collapsed sparse index can list many skipped files that do not exist on disk.
const MAX_FLAGGED_INDEX_BYTES = 4 * 1024 * 1024
const MAX_HASHED_BYTES = 32 * 1024 * 1024

type FlaggedEntry = { mode: string; oid: string }

// `ls-files -v --stage`: skip-worktree (S) or assume-unchanged (lowercase), excluding gitlinks and sparse directories.
export function isHiddenTrackedFile(record: string): boolean {
  return /^[Sa-z] 1[02]/.test(record)
}

// Fail closed only when Git selects a configured filter. Other files can still normalize CRLF.
async function cleanFilterOverrides(execution: GitExecOptions): Promise<string[]> {
  // A final command-line key distinguishes no drivers from a redirected or incomplete config read.
  const probe = `removalprobe-${randomUUID()}`
  const { stdout } = await gitExecFileAsync(
    [
      '-c',
      `orca.${probe}`,
      'config',
      '-z',
      '--get-regexp',
      `^(filter\\..*\\.(clean|process)|orca\\.${probe})$`
    ],
    {
      ...execution,
      // Legacy GIT_CONFIG redirects git config but does not affect hash-object.
      env: process.env.GIT_CONFIG === undefined ? undefined : withoutLegacyGitConfigEnv(),
      // Bound the generated -c arguments even on Windows.
      maxBuffer: 4096
    }
  )
  const records = stdout.split('\0')
  if (records.pop() !== '' || records.pop() !== `orca.${probe}`) {
    throw new Error('Incomplete filter configuration during removal')
  }
  const drivers = new Map<string, { clean?: boolean; process?: boolean }>()
  for (const record of records) {
    const match = /^(filter\.[^=\p{Cc}\uFFFD]+)\.(clean|process)\n(.*)$/su.exec(record)
    if (!match) {
      throw new Error('Cannot override a configured filter during removal')
    }
    const [, driver, key, command] = match
    drivers.set(driver, { ...drivers.get(driver), [key]: Boolean(command) })
  }
  const args: string[] = []
  for (const [driver, commands] of drivers) {
    // Git prefers process over clean, even when process is explicitly empty.
    if (commands.process ?? commands.clean) {
      args.push('-c', `${driver}.process=`, '-c', `${driver}.clean=`)
      args.push('-c', `${driver}.required=true`)
    }
  }
  return args
}

/**
 * Tracked files edited behind skip-worktree or assume-unchanged, which `git status` omits.
 * Warnings are best effort. A forced submodule removal needs proof that the scan completed.
 */
export async function listHiddenTrackedEdits(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  deadlineMs: number,
  mode: 'best-effort' | 'require-complete' = 'best-effort'
): Promise<string[]> {
  const required = mode === 'require-complete'
  const signal = abortSignalWithTimeout(options.signal, deadlineMs)
  const execution = {
    cwd: worktreePath,
    wslDistro: options.wslDistro,
    admissionTier: options.admissionTier ?? 'background',
    preferWslDirectGit: true,
    signal
  } as const
  const read = async (): Promise<string[]> => {
    const listFlagged = async (args: string[]): Promise<Map<string, FlaggedEntry> | null> => {
      const flagged = new Map<string, FlaggedEntry>()
      let remaining = required ? MAX_FLAGGED_INDEX_BYTES : MAX_FLAGGED_FILES
      let carry = ''
      const { stoppedEarly } = await gitStreamStdout(args, {
        ...execution,
        onStdout: (chunk) => {
          const records = (carry + chunk).split('\0')
          carry = records.pop() ?? ''
          for (const record of records) {
            if (!isHiddenTrackedFile(record)) {
              continue
            }
            // --stdin-paths cannot take a raw newline or leading quote.
            const match = /^. (\d{6}) ([\da-f]+) 0\t([^"\r\n][^\r\n]*)$/.exec(record)
            if (required && (!match || match[3].includes('\uFFFD'))) {
              throw new Error('Cannot verify a hidden submodule path')
            }
            if (match) {
              flagged.set(match[3], { mode: match[1], oid: match[2] })
              remaining -= required ? Buffer.byteLength(record) + 1 : 1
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
    // --sparse (Git 2.35+) keeps a sparse index unexpanded; older Git falls back once and caches it.
    const flagged = await withLocalGitCapabilityCacheForExecution(execution, (capabilities) =>
      capabilities.runWithFallback(
        'ls-files-sparse',
        () => listFlagged(['ls-files', '--sparse', '-v', '--stage', '-z']),
        () => listFlagged(['ls-files', '-v', '--stage', '-z']),
        isGitUsageExitError
      )
    )
    if (!flagged) {
      throw new Error('Incomplete hidden file listing')
    }
    const enabled = async (key: string) => {
      const { stdout } = await gitExecFileAsync(
        ['config', '--bool', '--get', '--default=true', key],
        execution
      )
      return stdout.trim() !== 'false'
    }
    let fileMode: boolean | undefined
    let symlinks: boolean | undefined
    let present = 0
    let bytes = 0
    let edited: string[] = []
    for (const [path, entry] of flagged) {
      signal.throwIfAborted()
      const fullPath = join(worktreePath, path)
      const info = await lstat(fullPath).catch((error: unknown) => {
        if (required && !isDefinitiveAbsence(error)) {
          throw error
        }
        return null
      })
      if (!info) {
        continue
      }
      if (required) {
        if (++present > MAX_FLAGGED_FILES || bytes + info.size > MAX_HASHED_BYTES) {
          throw new Error('Cannot verify hidden files within removal limits')
        }
        if (info.isSymbolicLink() && entry.mode === '120000') {
          // Hash the link text Git stores, even for a dangling link. Never open its target.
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
        if (entry.mode === '120000') {
          symlinks ??= await enabled('core.symlinks')
          if (symlinks) {
            return [path]
          }
        } else if (Boolean(info.mode & 0o100) !== (entry.mode === '100755')) {
          fileMode ??= await enabled('core.fileMode')
          if (fileMode) {
            return [path]
          }
        }
      }
      if (info.isFile() && bytes + info.size <= MAX_HASHED_BYTES) {
        bytes += info.size
        edited.push(path)
      }
    }
    // Files stored unnormalized (CRLF) match only without filters.
    for (const filterArgs of [['--no-filters'], []]) {
      if (edited.length === 0) {
        break
      }
      const config =
        required && filterArgs.length === 0 ? await cleanFilterOverrides(execution) : []
      const { stdout } = await gitExecFileAsync(
        [...config, 'hash-object', ...filterArgs, '--stdin-paths'],
        {
          ...execution,
          stdin: `${edited.join('\n')}\n`
        }
      )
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
    return await waitForPromiseWithSignal(read(), signal)
  } catch (error) {
    if (required || options.signal?.aborted) {
      throw error
    }
    return []
  }
}
