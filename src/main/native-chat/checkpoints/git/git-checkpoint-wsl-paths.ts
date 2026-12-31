import path from 'node:path'
import { runCheckpointGit, type CheckpointGitTarget } from './git-checkpoint-env'

/**
 * Git's relative answers count from the real folder it runs in, which a `\\wsl.localhost` or
 * symlinked cwd does not spell. Null when a relative answer has no Linux top level to count from.
 */
export function resolveWslRevParsePath(
  raw: string,
  topLevel: string,
  prefix: string
): string | null {
  if (!raw || !(raw.startsWith('/') || topLevel.startsWith('/'))) {
    return null
  }
  return path.posix.resolve(topLevel, prefix, raw)
}

/** The Linux paths of the repository around a folder in a distro; all null when Git finds none. */
export async function readWslRepositoryPaths(target: CheckpointGitTarget): Promise<{
  gitCommonDir: string | null
  indexPath: string | null
  topLevel: string | null
  /** The target's own folder, without the symlinks its spelling may go through. */
  folder: string | null
}> {
  const result = await runCheckpointGit(
    target,
    ['rev-parse', '--git-common-dir', '--git-path', 'index', '--show-toplevel', '--show-prefix'],
    { allowNonZeroExit: true }
  )
  const [common = '', index = '', topLevel = '', prefix = ''] =
    result.exitCode === 0 ? result.stdout.split(/\r?\n/) : []
  return {
    gitCommonDir: resolveWslRevParsePath(common, topLevel, prefix),
    indexPath: resolveWslRevParsePath(index, topLevel, prefix),
    topLevel: topLevel || null,
    folder: resolveWslRevParsePath('.', topLevel, prefix)
  }
}
