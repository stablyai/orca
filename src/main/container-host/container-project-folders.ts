import { realpath } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { ProjectMember, ProjectMemberKind } from '#shared/project/project-config-types'
import type { Project } from '#shared/project/project-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import {
  readRepoCommonDirFromGit,
  readWorktreeList
} from '../git/worktrees/catalog/worktree-list-reader'
import type { Store } from '../persistence/loading-store/store'
import { WORKTREE_CREATE_PREPARATION_DIRECTORY } from '#shared/worktree/creation/create-preparation'
import { isInsideFolder } from './container-run-args'
import { pathExists } from './container-tool'

/** The members of the project, each with its real path on this Mac. */
export function readMembers(
  store: Pick<Store, 'getRepos'>,
  project: Project
): Promise<(ProjectMember & { sourcePath: string })[]> {
  return Promise.all(
    (project.members ?? []).map(async (member) => {
      const repo = store
        .getRepos()
        .find(
          (entry) =>
            entry.id === member.repoId && getRepoExecutionHostId(entry) === LOCAL_EXECUTION_HOST_ID
        )
      const isLocalPath = !member.repoId && member.sourceHostId === LOCAL_EXECUTION_HOST_ID
      const path = repo?.path ?? (isLocalPath ? member.sourcePath : undefined)
      if (!path) {
        throw new Error(`${member.displayName} is not on this Mac.`)
      }
      return { ...member, sourcePath: await realpath(path) }
    })
  )
}

/** The real paths of the folders, of the repos and of all their worktrees. */
export async function readProjectFolders(
  entries: readonly { path: string; kind: ProjectMemberKind }[]
): Promise<string[]> {
  const folders = entries.filter(({ kind }) => kind === 'folder').map(({ path }) => path)
  const gitDirs: string[] = []
  const repoPaths = entries.filter(({ kind }) => kind === 'git').map(({ path }) => path)
  for (const repoPath of new Set(repoPaths)) {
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
