import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import { collectMultiRepoWorkspaceStatus } from '../source-control/multi-repo-status-aggregator'
import { bulkPathspecCommands } from '../../../git/source-control/git-pathspec'
import {
  isBeyondSymlinkRefusal,
  pathsBehindLinkedFolders,
  stageDeletionsBehindLinks
} from '../../../git/source-control/mutations/linked-folder-stage-paths'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { getGitCurrentBranchNameStrict } from '#shared/git/refs/git-current-branch'
import { companionMarkerInodeMatches } from './companion-marker-identity'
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
    (gitMarkerInode && !companionMarkerInodeMatches(gitMarkerInode, marker.ino))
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

// A submodule with only untracked or edited files inside is a listed change, but while its commit is
// unchanged `git add` has nothing to stage for it: its index entry stays the gitlink HEAD records.
async function unchangedGitlinks(
  checkoutPath: string,
  unstaged: readonly string[]
): Promise<Set<string>> {
  const wanted = new Set(unstaged)
  const gitlinks = new Set<string>()
  for (const command of bulkPathspecCommands(
    ['ls-files', '--stage', '-z', '--'],
    unstaged,
    checkoutPath,
    {},
    'git'
  )) {
    for (const entry of (await runTaskFolderGit(checkoutPath, command)).split('\0')) {
      const file = entry.slice(entry.indexOf('\t') + 1)
      if (entry.startsWith('160000 ') && wanted.has(file)) {
        gitlinks.add(file)
      }
    }
  }
  return gitlinks
}

async function stageReviewedPaths(
  member: TaskFolderMemberCheckout,
  selected: readonly string[],
  untracked: ReadonlySet<string>
): Promise<void> {
  const { checkoutPath } = member
  try {
    // Plain add exits 1 for a tracked file inside an ignored folder; --update stages it cleanly.
    for (const [addArgs, files] of [
      [['add', '--update', '--'], selected.filter((file) => !untracked.has(file))],
      [['add', '--'], selected.filter((file) => untracked.has(file))]
    ]) {
      for (const command of bulkPathspecCommands(addArgs, files, checkoutPath, {}, 'git')) {
        await assertMemberIdentity(member)
        await runTaskFolderGit(checkoutPath, command)
      }
    }
  } catch (error) {
    if (!isBeyondSymlinkRefusal(error)) {
      throw error
    }
    const wslDistro = parseWslUncPath(checkoutPath)?.distro
    const options = wslDistro ? { wslDistro } : {}
    const behindLinks = await pathsBehindLinkedFolders(checkoutPath, selected, error, options)
    // Deletions last: a file Git refuses must not leave them staged alone.
    await stageReviewedPaths(
      member,
      selected.filter((file) => !behindLinks.has(file)),
      untracked
    )
    await assertMemberIdentity(member)
    await stageDeletionsBehindLinks(checkoutPath, behindLinks, options)
  }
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
    const untracked = new Set(
      status.changes.filter((change) => change.untracked).map((change) => change.path)
    )
    await stageReviewedPaths(member, [...selected], untracked)
    // Reject concurrent staging or a reviewed file replaced by a directory.
    const staged = await runTaskFolderGit(member.checkoutPath, [
      'diff',
      '--cached',
      '--no-renames',
      '--name-status',
      '-z'
    ])
    const stagedFields = staged.split('\0')
    const indexPaths = stagedFields.filter((_, i) => i % 2 === 1)
    const deletions = new Set(indexPaths.filter((_, i) => stagedFields[i * 2] === 'D'))
    const indexed = new Set(indexPaths)
    const unstageable = await unchangedGitlinks(
      member.checkoutPath,
      [...selected].filter((file) => !indexed.has(file))
    )
    if (
      indexPaths.length !== selected.size - unstageable.size ||
      indexPaths.some((file) => !selected.has(file)) ||
      // --update stages a file replaced by a directory as a deletion, without the directory's files.
      status.changes.some((change) => change.worktreeStatus !== 'D' && deletions.has(change.path))
    ) {
      throw new Error('The index changed. Review the staged files before committing.')
    }
    if (indexPaths.length === 0) {
      throw new Error(
        'Nothing selected can be committed: a submodule records only its commit, not the files changed inside it.'
      )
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
