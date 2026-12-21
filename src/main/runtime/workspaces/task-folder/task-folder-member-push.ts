import type { GitPushTarget } from '../../../../shared/worktree/types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { validateGitPushTarget } from '../../../git/remotes/push-target-validation'
import { getGitCurrentBranchNameStrict } from '../../../../shared/git/refs/git-current-branch'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { buildComparePrUrl } from './companion-compare-url'
import { assertSafeGitArg, runTaskFolderGit } from './task-folder-git'
import { assertMemberIdentity, reviewedStatus } from './reviewed-member-action'

async function readGitConfigValue(checkoutPath: string, key: string): Promise<string> {
  return (await runTaskFolderGit(checkoutPath, ['config', '--get', key]).catch(() => '')).trim()
}

async function resolveFirstPublishRemote(checkoutPath: string, branch: string): Promise<string> {
  for (const key of [`branch.${branch}.pushRemote`, 'remote.pushDefault']) {
    const val = await readGitConfigValue(checkoutPath, key)
    if (val === '.') {
      throw new Error(
        'Push destination is configured to the local repository ("."); configure a remote to publish.'
      )
    }
    if (val) {
      return val
    }
  }
  if ((await readGitConfigValue(checkoutPath, `branch.${branch}.remote`)) === '.') {
    throw new Error(
      'Branch remote is configured to the local repository ("."); configure a remote to publish.'
    )
  }
  const remotes = (await runTaskFolderGit(checkoutPath, ['remote']).catch(() => ''))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (remotes.includes('origin')) {
    return 'origin'
  }
  if (remotes.length === 1) {
    return remotes[0]
  }
  throw new Error('No configured push remote found for this repository')
}

async function hasConfiguredUpstream(checkoutPath: string, branch: string): Promise<boolean> {
  const [remote, merge] = await Promise.all([
    readGitConfigValue(checkoutPath, `branch.${branch}.remote`),
    readGitConfigValue(checkoutPath, `branch.${branch}.merge`)
  ])
  return Boolean(remote && merge)
}

function extractDestinationBranch(refspec: string, fallbackBranch: string): string {
  const colonIdx = refspec.indexOf(':')
  if (colonIdx === -1) {
    return fallbackBranch
  }
  const dest = refspec
    .slice(colonIdx + 1)
    .trim()
    .replace(/^refs\/heads\//, '')
  return dest || fallbackBranch
}

export async function pushFoundCompanionMember(
  member: TaskFolderMemberCheckout,
  expectedStatus: string | undefined,
  pushTarget?: GitPushTarget,
  forceWithLease?: boolean
): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  await assertMemberIdentity(member)
  const runMemberGit = async (gitArgs: string[]): Promise<{ stdout: string }> => ({
    stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
  })
  const branch = await getGitCurrentBranchNameStrict(runMemberGit)
  if (!branch) {
    throw new Error('Cannot push detached HEAD; checkout a branch first')
  }

  if (pushTarget) {
    await validateGitPushTarget(member.checkoutPath, pushTarget)
  }
  const resolution = pushTarget
    ? {
        kind: 'target' as const,
        remote: pushTarget.remoteName,
        refspec: `HEAD:refs/heads/${pushTarget.branchName}`
      }
    : await resolveConfiguredGitPushTarget(runMemberGit)
  if (resolution.kind === 'rejected') {
    throw new Error(resolution.message)
  }

  const status = await reviewedStatus(member, expectedStatus)
  if (branch !== status.branch) {
    throw new Error('The branch changed. Refresh before pushing.')
  }
  const sourceRef = `refs/heads/${branch}`
  let effectiveRemote: string
  const pushFlags: string[] = []
  let destinationBranch = assertSafeGitArg(branch, 'branch')
  if (resolution.kind === 'target') {
    effectiveRemote = assertSafeGitArg(resolution.remote, 'remote')
    const safeRefspec = assertSafeGitArg(resolution.refspec, 'refspec')
    destinationBranch = extractDestinationBranch(safeRefspec, destinationBranch)
  } else {
    effectiveRemote = assertSafeGitArg(
      resolution.remote ??
        (await resolveFirstPublishRemote(member.checkoutPath, destinationBranch)),
      'remote'
    )
    const shouldSetUpstream =
      Boolean(resolution.remote) ||
      !(await hasConfiguredUpstream(member.checkoutPath, destinationBranch))
    if (shouldSetUpstream) {
      pushFlags.push('-u')
    }
    if (resolution.requireAbsentRemoteBranch) {
      pushFlags.push(`--force-with-lease=refs/heads/${resolution.requireAbsentRemoteBranch}:`)
    }
  }
  if (forceWithLease && !pushFlags.some((flag) => flag.startsWith('--force-with-lease'))) {
    pushFlags.push('--force-with-lease')
  }
  await reviewedStatus(member, expectedStatus)
  await assertMemberIdentity(member)
  await runTaskFolderGit(member.checkoutPath, [
    'push',
    ...pushFlags,
    '--end-of-options',
    effectiveRemote,
    `${sourceRef}:refs/heads/${destinationBranch}`
  ])
  const pushUrl = (
    await runTaskFolderGit(member.checkoutPath, [
      'remote',
      'get-url',
      '--push',
      '--',
      effectiveRemote
    ]).catch(() => '')
  ).trim()
  const remoteUrl =
    pushUrl ||
    (
      await runTaskFolderGit(member.checkoutPath, [
        'remote',
        'get-url',
        '--',
        effectiveRemote
      ]).catch(() => '')
    ).trim()
  return {
    branch: destinationBranch,
    remote: effectiveRemote,
    compareUrl: remoteUrl ? buildComparePrUrl(remoteUrl, destinationBranch) : null
  }
}
