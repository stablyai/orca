import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  readRepoCommonDirFromGit,
  readWorktreeList
} from '../git/worktrees/catalog/worktree-list-reader'
import { WORKTREE_CREATE_PREPARATION_DIRECTORY } from '#shared/worktree/creation/create-preparation'
import { isInsideFolder } from './container-run-args'
import { pathExists } from './container-tool'

/** The real paths of the repos and of all their worktrees. */
export async function readProjectFolders(repoPaths: readonly string[]): Promise<string[]> {
  const folders: string[] = []
  const gitDirs: string[] = []
  for (const repoPath of repoPaths) {
    // Orca on the Mac prepares hidden checkouts ahead of time and deletes them again.
    const worktrees = (await readWorktreeList(repoPath)).filter(
      ({ path }) => basename(dirname(path)) !== WORKTREE_CREATE_PREPARATION_DIRECTORY
    )
    for (const path of [repoPath, ...worktrees.map((worktree) => worktree.path)]) {
      if (await pathExists(path)) {
        folders.push(await realpath(path))
      }
    }
    const gitDir = await readRepoCommonDirFromGit(repoPath)
    if (!gitDir) {
      throw new Error(`Orca cannot read the git folder of ${repoPath}.`)
    }
    gitDirs.push(await realpath(gitDir))
  }
  const outside = gitDirs.find((dir) => !folders.some((folder) => isInsideFolder(dir, folder)))
  if (outside) {
    throw new Error(`The git folder ${outside} is outside the project, so git cannot run there.`)
  }
  return folders
}

/** The author of commits, because the container does not have the git settings of the Mac. */
export async function readGitAuthor(repoPath: string): Promise<[string, string][]> {
  const author: [string, string][] = []
  for (const key of ['user.name', 'user.email']) {
    // `git config` fails when the key is not set.
    const value = await gitExecFileAsync(['config', key], { cwd: repoPath }).then(
      ({ stdout }) => stdout.trim(),
      () => ''
    )
    if (value) {
      author.push([key, value])
    }
  }
  return author
}
