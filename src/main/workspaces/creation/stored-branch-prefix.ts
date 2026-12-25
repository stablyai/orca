import type { GitCommandRunner } from '../../../shared/git/remotes/git-effective-upstream'
import { foldGitRefNameCase } from '../../git/refs/resolution/branch-namespace-conflict'
import { getConfiguredBranchPrefix } from './worktree-branch-name'

/**
 * Case-insensitive repos store `Team/new` inside an existing `team/` ref folder, and Git then
 * cannot push `Team/new` by name. Reuse the stored spelling for the prefix.
 */
export async function withStoredBranchPrefixCase<
  T extends Parameters<typeof getConfiguredBranchPrefix>[0]
>(git: GitCommandRunner, settings: T, username: string | null): Promise<T> {
  const prefix = getConfiguredBranchPrefix(settings, username)
  if (!prefix) {
    return settings
  }
  // Best effort: an unreadable repo keeps the configured spelling and fails later with its own error.
  const stored = await readStoredPrefix(git, prefix).catch(() => prefix)
  return stored === prefix
    ? settings
    : { ...settings, branchPrefix: 'custom', branchPrefixCustom: stored }
}

async function readStoredPrefix(git: GitCommandRunner, prefix: string): Promise<string> {
  const { stdout: ignoreCase } = await git([
    'config',
    '--type=bool',
    '--default=false',
    '--get',
    'core.ignorecase'
  ])
  if (ignoreCase.trim() !== 'true') {
    return prefix
  }
  const { stdout } = await git(['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'])
  const segments = prefix.split('/')
  const foldedSegments = segments.map(foldGitRefNameCase)
  let stored = prefix
  let storedDepth = 0
  for (const branch of stdout.split(/\r?\n/)) {
    if (branch.startsWith(`${prefix}/`)) {
      return prefix
    }
    const folders = branch.split('/').slice(0, -1)
    const mismatch = foldedSegments.findIndex(
      (segment, index) =>
        folders[index] === undefined || foldGitRefNameCase(folders[index]) !== segment
    )
    const depth = mismatch === -1 ? segments.length : mismatch
    if (depth > storedDepth) {
      storedDepth = depth
      stored = [...folders.slice(0, depth), ...segments.slice(depth)].join('/')
    }
  }
  return stored
}
