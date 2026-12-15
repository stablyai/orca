import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { collectMultiRepoWorkspaceStatus } from '../source-control/multi-repo-status-aggregator'
import { bulkPathspecCommands } from '../../../git/source-control/git-pathspec'
import { getGitCurrentBranchNameStrict } from '../../../../shared/git/refs/git-current-branch'
import { runTaskFolderGit } from './task-folder-git'

async function canonicalGitDir(
  cwd: string,
  flag: '--git-dir' | '--git-common-dir'
): Promise<string> {
  return fs.realpath(path.resolve(cwd, await runTaskFolderGit(cwd, ['rev-parse', flag])))
}

export async function assertMemberIdentity(member: TaskFolderMemberCheckout): Promise<void> {
  const { checkoutPath, sourcePath, gitMarkerInode, gitdirPath } = member
  const [dir, marker] = await Promise.all([
    fs.lstat(checkoutPath),
    fs.lstat(path.join(checkoutPath, '.git'))
  ])
  const changed = new Error(
    'The repository checkout has been replaced. Check the task folder before continuing.'
  )
  if (
    !dir.isDirectory() ||
    !(marker.isFile() || marker.isDirectory()) ||
    (gitMarkerInode && gitMarkerInode !== `${marker.dev}:${marker.ino}`)
  ) {
    throw changed
  }
  const [expected, actual] = gitdirPath
    ? await Promise.all([fs.realpath(gitdirPath), canonicalGitDir(checkoutPath, '--git-dir')])
    : await Promise.all([
        canonicalGitDir(sourcePath, '--git-common-dir'),
        canonicalGitDir(checkoutPath, '--git-common-dir')
      ])
  if (expected !== actual) {
    throw changed
  }
}

export async function reviewedStatus(
  member: TaskFolderMemberCheckout,
  expectedStatus: string | undefined
) {
  if (!expectedStatus) {
    throw new Error(
      'Missing review status. Update your Orca client and review the repository again.'
    )
  }
  await assertMemberIdentity(member)
  const snapshot = await collectMultiRepoWorkspaceStatus({
    workspaceRoot: member.checkoutPath,
    explicitMembers: [member],
    includeCommitted: false,
    discoverNested: false
  })
  const current = snapshot.repositories[0]
  if (!current || current.statusToken !== expectedStatus) {
    throw new Error(
      'Repository changed or could not be verified. Refresh and review the changes before retrying.'
    )
  }
  return current
}

export async function prepareReviewedCommit(
  member: TaskFolderMemberCheckout,
  args: { expectedStatus?: string; selectedPaths?: string[]; stageAllIfIndexEmpty?: boolean }
): Promise<boolean> {
  const status = await reviewedStatus(member, args.expectedStatus)
  const committedStagedOnly = status.changes.some((change) => change.staged)
  if (committedStagedOnly && args.selectedPaths !== undefined) {
    throw new Error('Review the staged changes before committing.')
  }
  if (!committedStagedOnly) {
    if (args.stageAllIfIndexEmpty === false) {
      throw new Error('No staged changes to commit')
    }
    const reviewed = new Set(status.changes.map((change) => change.path))
    const selected = new Set(args.selectedPaths ?? reviewed)
    if (!selected.size || [...selected].some((file) => !reviewed.has(file) || file.endsWith('/'))) {
      throw new Error('Select files from the current changes before committing.')
    }
    for (const command of bulkPathspecCommands(
      ['add', '--'],
      [...selected],
      member.checkoutPath,
      {},
      'git'
    )) {
      await assertMemberIdentity(member)
      await runTaskFolderGit(member.checkoutPath, command)
    }
    // Reject concurrent staging or a reviewed file replaced by a directory.
    const staged = await runTaskFolderGit(member.checkoutPath, [
      'diff',
      '--cached',
      '--no-renames',
      '--name-status',
      '-z'
    ])
    const indexPaths = staged.split('\0').filter((_, i) => i % 2 === 1)
    if (indexPaths.length !== selected.size || indexPaths.some((file) => !selected.has(file))) {
      throw new Error('The index changed. Review the staged files before committing.')
    }
    if (
      (await getGitCurrentBranchNameStrict(async (gitArgs) => ({
        stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
      }))) !== status.branch
    ) {
      throw new Error('The branch changed. Review the staged files before committing.')
    }
  }

  return committedStagedOnly
}
