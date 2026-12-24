import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { PUSH_TRACKING_FAILURE_PREFIX } from '../../../../shared/git/remotes/git-remote-error'
import { retryOnGitLockContention } from '../../../../shared/git/commands/git-lock-contention'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { prepareWorktreePushTarget } from '../../../ipc/worktrees/worktree-remote'
import { readOperationInProgress } from '../../../git/source-control/mutations/git-conflict-operation'
import type { GitPushLease, GitPushTarget } from '../../../../shared/worktree/types'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { validateGitPushTarget } from '../../../git/remotes/push-target-validation'
import { getGitCurrentBranchNameStrict } from '../../../../shared/git/refs/git-current-branch'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { runTaskFolderPush } from './task-folder-push-command'
import { errorMessage } from '../../../../shared/errors/error-message'
import { submodulePushMode } from './task-folder-submodule-push'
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

async function matchesConfiguredUpstream(
  cwd: string,
  sourceRef: string,
  remote: string,
  branch: string,
  { upstreamName: name, upstreamOid }: GitPushLease
): Promise<boolean> {
  const destination = `${remote}/${branch}`
  const disambiguated = name === `remotes/${destination}`
  if (!disambiguated && name !== destination) {
    return false
  }
  // The same short name can refer to a different remote when pushRemote contains a slash.
  const tracking = await runTaskFolderGit(cwd, [
    'for-each-ref',
    '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(upstream:short)',
    sourceRef
  ])
  const trackingRef = `refs/remotes/${destination}`
  const branchRef = `refs/heads/${branch}`
  if (tracking === [sourceRef, remote, branchRef, trackingRef, name].join('\0')) {
    if (!disambiguated) {
      return true
    }
    const remotes = await runTaskFolderGit(cwd, ['remote'])
    return !remotes.split(/\r?\n/).some((candidate) => name.startsWith(`${candidate}/`))
  }

  // Status can synthesize origin/<branch> even before a local branch has an upstream.
  if (
    disambiguated ||
    remote !== 'origin' ||
    sourceRef !== branchRef ||
    tracking !== [sourceRef, '', '', '', ''].join('\0')
  ) {
    return false
  }
  const [remotes, ref, keys] = await Promise.all([
    runTaskFolderGit(cwd, ['remote']),
    runTaskFolderGit(cwd, [
      'for-each-ref',
      '--format=%(refname)%00%(refname:short)%00%(objectname)',
      trackingRef
    ]),
    runTaskFolderGit(cwd, ['config', '--null', '--list', '--name-only'])
  ])
  const config = new Set(keys.split('\0'))
  return (
    remotes === 'origin' &&
    ref === [trackingRef, name, upstreamOid].join('\0') &&
    !config.has(`branch.${branch}.remote`) &&
    !config.has(`branch.${branch}.merge`) &&
    !config.has(`branch.${branch}.pushremote`)
  )
}

export async function pushFoundCompanionMember(
  member: TaskFolderMemberCheckout,
  expectedStatus: string | undefined,
  pushTarget?: GitPushTarget,
  forceWithLease?: boolean | GitPushLease,
  setUpstream?: boolean
): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  // Older workspaces may have no creation-time marker to check after the push.
  if (!member.gitMarkerInode) {
    const marker = await lstat(path.join(member.checkoutPath, '.git'))
    member = { ...member, gitMarkerInode: `${marker.dev}:${marker.ino}` }
  }
  await assertMemberIdentity(member)
  const runMemberGit = async (gitArgs: string[]): Promise<{ stdout: string }> => ({
    stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
  })
  const branch = await getGitCurrentBranchNameStrict(runMemberGit)
  if (!branch) {
    throw new Error('Cannot push detached HEAD; checkout a branch first')
  }

  const status = await reviewedStatus(member, expectedStatus)
  if (branch !== status.branch) {
    throw new Error('The branch changed. Refresh before pushing.')
  }
  const gitOptions = { wslDistro: parseWslUncPath(member.checkoutPath)?.distro }
  if (pushTarget) {
    // Prepare the fork without changing upstream before the final reviewed status check.
    pushTarget = pushTarget.remoteUrl
      ? await prepareWorktreePushTarget(
          member.checkoutPath,
          pushTarget,
          undefined,
          member.repoId,
          gitOptions
        )
      : await validateGitPushTarget(member.checkoutPath, pushTarget, gitOptions)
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
    setUpstream =
      setUpstream ||
      Boolean(resolution.remote) ||
      !(await hasConfiguredUpstream(member.checkoutPath, destinationBranch))
    if (resolution.requireAbsentRemoteBranch) {
      pushFlags.push(`--force-with-lease=refs/heads/${resolution.requireAbsentRemoteBranch}:`)
    }
  }
  if (forceWithLease && typeof forceWithLease === 'object') {
    const { upstreamName, upstreamOid } = forceWithLease
    if (
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(upstreamOid) ||
      pushFlags.some((flag) => flag.startsWith('--force-with-lease')) ||
      (pushTarget
        ? upstreamName !== `${effectiveRemote}/${destinationBranch}`
        : !(await matchesConfiguredUpstream(
            member.checkoutPath,
            sourceRef,
            effectiveRemote,
            destinationBranch,
            forceWithLease
          )))
    ) {
      throw new Error(
        pushTarget
          ? 'The push destination changed. Refresh and review the remote branch.'
          : 'Could not verify the push destination. Set the branch upstream or choose an explicit destination, then refresh and review.'
      )
    }
    pushFlags.push(`--force-with-lease=refs/heads/${destinationBranch}:${upstreamOid}`)
  } else if (forceWithLease && !pushFlags.some((flag) => flag.startsWith('--force-with-lease'))) {
    pushFlags.push('--force-with-lease')
  }
  const recursion = await submodulePushMode(member.checkoutPath)
  const verifyPush = async () => {
    const { headOid } = await reviewedStatus(member, expectedStatus)
    if (!headOid) {
      throw new Error('No reviewed commit to push. Commit changes and refresh before pushing.')
    }
    await assertMemberIdentity(member)
    if ((await readOperationInProgress(member.checkoutPath, gitOptions)) === 'git am') {
      throw new Error('Finish or abort the git am in progress before pushing.')
    }
    return headOid
  }
  if (recursion) {
    // Git forwards the named source to the children. Only the pinned push may publish the parent.
    await verifyPush()
    await runTaskFolderPush(member.checkoutPath, [
      ...pushFlags,
      '--recurse-submodules=only',
      '--end-of-options',
      effectiveRemote,
      `${sourceRef}:refs/heads/${destinationBranch}`
    ])
    if (recursion === 'only') {
      return { branch: destinationBranch, remote: effectiveRemote, compareUrl: null }
    }
    pushFlags.push('--recurse-submodules=check')
  }
  const headOid = await verifyPush()
  await runTaskFolderPush(member.checkoutPath, [
    ...pushFlags,
    '--end-of-options',
    effectiveRemote,
    // A bare OID refspec can resolve to a branch named after the OID.
    `${headOid}^{commit}:refs/heads/${destinationBranch}`
  ])
  // Pushing an immutable commit leaves Git without a local branch for --set-upstream.
  if (setUpstream) {
    const writeTrackingKey = (key: string, value: string) =>
      retryOnGitLockContention(async () => {
        await assertMemberIdentity(member)
        await runTaskFolderGit(member.checkoutPath, [
          'config',
          '--local',
          '--replace-all',
          `branch.${branch}.${key}`,
          value
        ])
      })
    try {
      await writeTrackingKey('remote', effectiveRemote)
      await writeTrackingKey('merge', `refs/heads/${destinationBranch}`)
      const rebase = await readGitConfigValue(member.checkoutPath, 'branch.autoSetupRebase')
      if (/^(remote|always)$/i.test(rebase)) {
        await writeTrackingKey('rebase', 'true')
      }
    } catch (error) {
      throw new Error(
        `${PUSH_TRACKING_FAILURE_PREFIX} Check the tracking settings for "${branch}" before pushing again. ${errorMessage(error)}`,
        { cause: error }
      )
    }
  }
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
    compareUrl: remoteUrl ? buildComparePrUrl(remoteUrl, destinationBranch, gitOptions) : null
  }
}
