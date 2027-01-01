import { access } from 'node:fs/promises'
import { errorMessage } from '#shared/errors/error-message'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'

const LOCAL_TIMEOUT_MS = 5 * 60_000
const FETCH_TIMEOUT_MS = 20 * 60_000

export async function git(cwd: string, args: string[], signal?: AbortSignal): Promise<string> {
  const { stdout } = await gitExecFileAsync(
    // The user's hooks and signing prompts belong to their own commits, not to these copies.
    ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args],
    {
      cwd,
      hostGit: true,
      signal,
      timeout: args[0] === 'fetch' || args[0] === 'ls-remote' ? FETCH_TIMEOUT_MS : LOCAL_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024
    }
  )
  return stdout.trim()
}

export async function succeeds(cwd: string, args: string[]): Promise<boolean> {
  return git(cwd, args).then(
    () => true,
    () => false
  )
}

export const lines = (output: string): string[] => output.split('\n').filter(Boolean)

export function lastLine(error: unknown): string {
  const stderr = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr) : ''
  return lines(stderr.trim() || errorMessage(error)).at(-1) ?? ''
}

export async function pathExists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}
