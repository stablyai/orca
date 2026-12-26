import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isGitUsageExitError } from '../../../../shared/git/commands/git-command-failure-text'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import { withLocalGitCapabilityCacheForExecution } from '../../command-runner/host-routing/git-capability-state'

// People hide a few files by hand; more flags than this come from sparse checkouts or core.ignorestat.
const MAX_FLAGGED_FILES = 500
const MAX_HASHED_BYTES = 32 * 1024 * 1024

// `ls-files -v --stage`: skip-worktree (S) or assume-unchanged (lowercase), excluding gitlinks and sparse directories.
export function isHiddenTrackedFile(record: string): boolean {
  return /^[Sa-z] 1[02]/.test(record)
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
    const listFlagged = async (args: string[]): Promise<Map<string, string> | null> => {
      const flagged = new Map<string, string>()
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
            const match = /^. \d{6} ([\da-f]+) 0\t([^"\r\n][^\r\n]*)$/.exec(record)
            if (required && (!match || match[2].includes('\uFFFD'))) {
              throw new Error('Cannot verify a hidden submodule path')
            }
            if (match) {
              flagged.set(match[2], match[1])
            }
          }
          return flagged.size > MAX_FLAGGED_FILES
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
    let bytes = 0
    let edited: string[] = []
    for (const path of flagged.keys()) {
      signal.throwIfAborted()
      const info = await lstat(join(worktreePath, path)).catch((error: unknown) => {
        if (required && !isDefinitiveAbsence(error)) {
          throw error
        }
        return null
      })
      if (!info) {
        continue
      }
      if (info.isFile() && bytes + info.size <= MAX_HASHED_BYTES) {
        bytes += info.size
        edited.push(path)
      } else if (required) {
        throw new Error('Cannot verify hidden file within removal limits')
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
      edited = edited.filter((path, index) => oids[index].trim() !== flagged.get(path))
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
