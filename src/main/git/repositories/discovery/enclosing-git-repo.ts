import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { awaitWindowsHostGitEnvironmentReady } from '../../command-runner/host-routing/windows-host-git-environment'
import { withoutWin32Namespace } from '../../../runtime/repositories/win32-namespaced-project-path'
import { isRepoRootOrTrackedFolder, normalizeGitRepoRootForInputPath } from './repo-detection'
import {
  gitRepoOutput,
  readGitPathOutput,
  runGitRepoCommands,
  type GitRepoCommands
} from './repo-detection-command'

function* findEnclosingGitRepoRootCommands(path: string): GitRepoCommands<string | null> {
  try {
    const toplevel = readGitPathOutput(
      yield* gitRepoOutput(['rev-parse', '--show-toplevel'], { cwd: path })
    )
    return toplevel && (yield* isRepoRootOrTrackedFolder(path))
      ? normalizeGitRepoRootForInputPath(path, toplevel)
      : null
  } catch {
    return null
  }
}

/** Registration's root-or-tracked-folder rule by Git alone: its marker fallback reads the disk synchronously. */
export function findEnclosingGitRepoRootAsync(path: string): Promise<string | null> {
  return runGitRepoCommands(findEnclosingGitRepoRootCommands(path))
}

export async function findGitRepoRootOfTypedFolder(folderPath: string): Promise<string | null> {
  const path = withoutWin32Namespace(folderPath.trim())
  const folder = isAbsolute(path) ? await stat(path).catch(() => null) : null
  if (!folder?.isDirectory()) {
    return null
  }
  await awaitWindowsHostGitEnvironmentReady({ cwd: path })
  return findEnclosingGitRepoRootAsync(path)
}
