import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { mapWithConcurrencyUntilFailure } from '#shared/concurrency/map-with-concurrency'
import {
  joinWslUncGitPath,
  toWindowsWslNameChars,
  toWindowsWslUncPath,
  wslDistroForCommand
} from '#shared/file-access/wsl-paths'
import { ownRetainedString } from '#shared/text/own-retained-string'
import { unconfirmedCheckoutAtPathError } from '#shared/worktree/removal/removal'
import { gitStreamStdout } from '../../command-runner/git-stream-stdout'
import {
  getErrorCode,
  gitExecOptions,
  type GitWorktreeExecOptions
} from '../worktree-operation-options'

// Git can treat assumed-clean files and edits outside the cone as unchanged at removal.
export async function verifySkippedPathsAbsent(
  worktreePath: string,
  directories: string[],
  options: GitWorktreeExecOptions
): Promise<void> {
  const included = new Set(directories)
  for (const name of included) {
    const slash = name.lastIndexOf('/')
    if (slash > 0) {
      included.add(name.slice(0, slash))
    }
  }
  const skipped = new Set<string>()
  let carry = ''
  let excludedPrefix: string | undefined
  const { stoppedEarly } = await gitStreamStdout(['ls-files', '-v', '--stage', '-z'], {
    ...gitExecOptions(worktreePath, options),
    preferWslDirectGit: true,
    timeoutMs: options.timeout,
    maxBuffer: Number.MAX_SAFE_INTEGER,
    maxStderrBuffer: 4096,
    onStdout: (chunk) => {
      const records = (carry + chunk).split('\0')
      carry = records.pop() ?? ''
      for (const record of records) {
        const match = /^([HS]) [0-7]{6} [\da-f]+ 0\t(.+)$/s.exec(record)
        if (!match) {
          return true
        }
        if (match[1] === 'S') {
          const name = match[2]
          if (name.includes('\uFFFD')) {
            return true
          }
          // ls-files groups siblings, so deep shared paths need only one prefix walk per subtree.
          if (excludedPrefix && name.startsWith(excludedPrefix)) {
            continue
          }
          const root = skippedRoot(name, included)
          excludedPrefix = root === name ? undefined : ownRetainedString(`${root}/`)
          if (!skipped.has(root)) {
            if (skipped.size >= 8192) {
              return true
            }
            skipped.add(ownRetainedString(root))
          }
        }
      }
      return carry.length > 65536
    }
  })
  if (stoppedEarly || carry) {
    throw unconfirmedCheckoutAtPathError(worktreePath)
  }
  const distro = wslDistroForCommand(worktreePath, options.wslDistro)
  const root =
    distro && worktreePath.startsWith('/') && !worktreePath.startsWith('//')
      ? toWindowsWslUncPath(worktreePath, distro)
      : worktreePath
  await mapWithConcurrencyUntilFailure([...skipped], 2, async (name) => {
    options.signal?.throwIfAborted()
    const path =
      joinWslUncGitPath(root, name) ?? join(root, distro ? toWindowsWslNameChars(name) : name)
    try {
      await lstat(path)
    } catch (error) {
      if (getErrorCode(error) === 'ENOENT') {
        return
      }
      throw error
    }
    throw unconfirmedCheckoutAtPathError(worktreePath)
  })
}

// One absent directory covers its whole subtree, even on an expanded index.
function skippedRoot(name: string, included: Set<string>): string {
  let slash = name.indexOf('/')
  while (slash > 0) {
    const parent = name.slice(0, slash)
    if (!included.has(parent)) {
      return parent
    }
    slash = name.indexOf('/', slash + 1)
  }
  return name
}
