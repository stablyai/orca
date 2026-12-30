import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { ProjectMember, ProjectMemberKind } from '#shared/project/project-config-types'
import type { Project } from '#shared/project/project-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { readRepoCommonDirFromGit } from '../git/worktrees/catalog/worktree-list-reader'
import type { Store } from '../persistence/loading-store/store'
import { isInsideFolder } from './container-run-args'

/** The members of the project, each with its path on this Mac. */
export function readMembers(
  store: Pick<Store, 'getRepos'>,
  project: Project
): (ProjectMember & { sourcePath: string })[] {
  return (project.members ?? []).map((member) => {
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
    return { ...member, sourcePath: path }
  })
}

/**
 * The real paths of the folders. Throws when a folder or its git folder leads out of the project:
 * an agent of an earlier container can put such a link there.
 */
export async function resolveProjectFolders(
  folders: readonly { path: string; kind: ProjectMemberKind }[]
): Promise<string[]> {
  const resolved = await Promise.all(
    folders.map(async ({ path, kind }) => ({
      path,
      kind,
      real: await realpath(path),
      realParents: await Promise.all(parentFolders(path).map((parent) => realpath(parent)))
    }))
  )
  for (const { path, kind, real, realParents } of resolved) {
    // Real paths on both sides, because two folders can reach the project by different links.
    if (
      resolved.some(
        (other) =>
          !isInsideFolder(real, other.real) &&
          realParents.some((parent) => isInsideFolder(parent, other.real))
      )
    ) {
      throw new Error(`${path} is a link to a folder outside the project.`)
    }
    if (kind === 'git') {
      const gitDir = await readRepoCommonDirFromGit(real)
      if (!gitDir) {
        throw new Error(`Orca cannot read the git folder of ${path}.`)
      }
      if (!isInsideFolder(await realpath(gitDir), real)) {
        throw new Error(
          `The git folder of ${path} is outside that folder, so git cannot run there.`
        )
      }
    }
  }
  return resolved.map(({ real }) => real)
}

function parentFolders(path: string): string[] {
  const parent = dirname(path)
  return parent === path ? [] : [parent, ...parentFolders(parent)]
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
