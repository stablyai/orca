import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { resolveGitCommonDirectory } from '../../../shared/git/metadata/git-common-directory'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { routeLocalGitOptions } from '../../git/command-runner/host-routing/local-git-runtime-route'
import { foldGitRefNameCase } from '../../git/refs/resolution/branch-namespace-conflict'
import {
  guardWslUncPathAccess,
  wslStopTripwireForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import { getConfiguredBranchPrefix } from './worktree-branch-name'

type PrefixGitOptions = { wslDistro?: string }

/**
 * Case-insensitive repos store `Team/new` inside an existing `team/` ref folder, and Git then
 * cannot push `Team/new` by name. Reuse the stored spelling for the prefix.
 */
export async function withStoredBranchPrefixCase<
  T extends Parameters<typeof getConfiguredBranchPrefix>[0]
>(
  repoPath: string,
  gitOptions: PrefixGitOptions,
  settings: T,
  username: string | null
): Promise<T> {
  const prefix = getConfiguredBranchPrefix(settings, username)
  if (!prefix) {
    return settings
  }
  // Best effort: an unreadable repo keeps the configured spelling and fails later with its own error.
  const stored = await readStoredPrefix(repoPath, gitOptions, prefix).catch(() => prefix)
  return stored === prefix
    ? settings
    : { ...settings, branchPrefix: 'custom', branchPrefixCustom: stored }
}

async function readStoredPrefix(
  repoPath: string,
  gitOptions: PrefixGitOptions,
  prefix: string
): Promise<string> {
  const segments = prefix.split('/')
  const stored = await guardWslUncPathAccess(repoPath, () =>
    readLooseRefFolders(repoPath, gitOptions, segments)
  )
  // Checked before any Git process: most creates find the configured folder on disk.
  if (stored.join('/') === prefix) {
    return prefix
  }
  const git = async (argv: string[]): Promise<string> =>
    (await gitExecFileAsync(argv, { cwd: repoPath, ...gitOptions })).stdout
  const ignoreCase = await git(['config', '--type=bool', '--get', 'core.ignorecase'])
  if (ignoreCase.trim() !== 'true') {
    return prefix
  }
  if (stored.length < segments.length) {
    const branches = (await git(['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/']))
      .split(/\r?\n/)
      .map((branch) => branch.split('/'))
    for (const segment of segments.slice(stored.length)) {
      const depth = stored.length
      const folders = branches
        .filter(
          (parts) =>
            parts.length > depth + 1 && stored.every((name, index) => parts[index] === name)
        )
        .map((parts) => parts[depth])
      stored.push(findStoredFolder(folders, segment) ?? segment)
    }
  }
  return stored.join('/')
}

/** Git writes a new ref into the folder on disk, whatever spelling packed refs use. */
async function readLooseRefFolders(
  repoPath: string,
  gitOptions: PrefixGitOptions,
  segments: readonly string[]
): Promise<string[]> {
  const stored: string[] = []
  const commonDir = await resolveGitCommonDirectory(repoPath, {
    ...routeLocalGitOptions({ cwd: repoPath, ...gitOptions }),
    beforeTouch: wslStopTripwireForPath(repoPath)
  })
  if (!commonDir) {
    return stored
  }
  for (const segment of segments) {
    const entries = await readdir(join(commonDir, 'refs', 'heads', ...stored), {
      withFileTypes: true
    }).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return []
      }
      throw error
    })
    const folder = findStoredFolder(
      entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name),
      segment
    )
    if (!folder) {
      break
    }
    stored.push(folder)
  }
  return stored
}

function findStoredFolder(folders: readonly string[], segment: string): string | undefined {
  if (folders.includes(segment)) {
    return segment
  }
  const folded = foldGitRefNameCase(segment)
  return folders.find((folder) => foldGitRefNameCase(folder) === folded)
}
