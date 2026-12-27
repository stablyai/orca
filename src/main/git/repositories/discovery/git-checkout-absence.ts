import { lstat, realpath, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { isDescendantOrEqualExact } from '../../../filesystem/local-file-io/filesystem-path-containment'
import { extractExecError } from '../../command-runner/process-capture/exec-error'
import { readGitWorktreeRootCommands, runGitRepoCommands } from './repo-detection-command'
import { normalizeGitRepoRootForInputPath } from './repo-detection'

const GIT_DISCOVERY_MISS =
  /^fatal: not a git repository \(or any (?:of the parent directories\): \.git\r?$|parent up to mount point )/m

export async function hasConfirmedNoGitCheckoutAtRoot(path: string): Promise<boolean> {
  let root: string | null
  try {
    root = await runGitRepoCommands(readGitWorktreeRootCommands(path))
    if (!root) {
      return false
    }
  } catch (error) {
    if (!GIT_DISCOVERY_MISS.test(extractExecError(error).stderr)) {
      return false
    }
    root = null
  }
  if (!(await stat(path).catch(() => null))?.isDirectory()) {
    return false
  }

  // Git can miss damaged metadata; dangling symlinks and unreadable entries are still evidence.
  const [dotGit, head, objects, refs] = await Promise.all(
    ['.git', 'HEAD', 'objects', 'refs'].map(async (name) => {
      try {
        await lstat(join(path, name))
        return true
      } catch (error) {
        return !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      }
    })
  )
  if (dotGit || head || (objects && refs)) {
    return false
  }
  if (root === null) {
    return true
  }
  const [realRoot, realPath] = await Promise.all([
    realpath(normalizeGitRepoRootForInputPath(path, root)),
    realpath(path)
  ]).catch(() => [])
  return (
    !!realRoot &&
    !!realPath &&
    relative(realRoot, realPath) !== '' &&
    isDescendantOrEqualExact(realPath, realRoot)
  )
}
