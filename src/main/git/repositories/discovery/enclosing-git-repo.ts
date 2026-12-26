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
