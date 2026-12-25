import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { GitRuntimeOptions } from '../../command-runner/git-runtime-options'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'

// People hide a few files by hand; more flags than this come from sparse checkouts or core.ignorestat.
const MAX_FLAGGED_FILES = 500
const MAX_HASHED_BYTES = 32 * 1024 * 1024

/**
 * Tracked files edited behind skip-worktree or assume-unchanged, which `git status` omits.
 * Best effort: past a cap, or on any failure, it reports nothing.
 */
export async function listHiddenTrackedEdits(
  worktreePath: string,
  options: GitRuntimeOptions = {},
  deadlineMs: number
): Promise<string[]> {
  const signal = abortSignalWithTimeout(options.signal, deadlineMs)
  const execution = {
    cwd: worktreePath,
    wslDistro: options.wslDistro,
    admissionTier: options.admissionTier ?? 'background',
    preferWslDirectGit: true,
    signal
  } as const
  const read = async (): Promise<string[]> => {
    const flagged = new Map<string, string>()
    let carry = ''
    const { stoppedEarly } = await gitStreamStdout(['ls-files', '-v', '--stage', '-z'], {
      ...execution,
      onStdout: (chunk) => {
        const records = (carry + chunk).split('\0')
        carry = records.pop() ?? ''
        for (const record of records) {
          // `S` is skip-worktree; a lowercase tag is assume-unchanged. --stdin-paths cannot take a raw newline or leading quote.
          const match = /^[Sa-z] \d+ ([\da-f]+) 0\t([^"\r\n][^\r\n]*)$/.exec(record)
          if (match) {
            flagged.set(match[2], match[1])
          }
        }
        return flagged.size > MAX_FLAGGED_FILES
      }
    })
    if (stoppedEarly) {
      return []
    }
    let bytes = 0
    let edited: string[] = []
    for (const path of flagged.keys()) {
      signal.throwIfAborted()
      const info = await lstat(join(worktreePath, path)).catch(() => null)
      if (info?.isFile() && bytes + info.size <= MAX_HASHED_BYTES) {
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
      const oids = stdout.trim().split('\n')
      edited = edited.filter((path, index) => oids[index].trim() !== flagged.get(path))
    }
    return edited
  }
  try {
    return await waitForPromiseWithSignal(read(), signal)
  } catch (error) {
    if (options.signal?.aborted) {
      throw error
    }
    return []
  }
}
