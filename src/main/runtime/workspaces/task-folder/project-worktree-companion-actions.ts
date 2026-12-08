import path from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { normalizeForgeWebHost } from '../../../../shared/git/remotes/git-remote-host-alias'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { Store } from '../../../persistence/loading-store/store'
import { assertSafeGitArg, runTaskFolderGit } from './task-folder-git'

export async function commitCompanionMember(args: {
  store: Pick<Store, 'getWorktreeMetaForHost'>
  worktreeId: string
  memberRootPath: string
  message: string
  stageAllIfIndexEmpty?: boolean
}): Promise<{ commitHash: string; committedStagedOnly: boolean }> {
  const trimmedMessage = args.message.trim()
  if (!trimmedMessage) {
    throw new Error('Commit message is required')
  }
  const meta = readWorktreeMetaForHost(args.store, args.worktreeId, LOCAL_EXECUTION_HOST_ID)
  const members = meta?.taskFolderMembers ?? []
  const targetPath = path.resolve(args.memberRootPath)
  const member = members.find(
    (entry) => entry.kind === 'git' && path.resolve(entry.checkoutPath) === targetPath
  )
  if (!member) {
    throw new Error('Companion repository not found in this workspace')
  }

  const stagedNames = (
    await runTaskFolderGit(member.checkoutPath, ['diff', '--cached', '--name-only'])
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)

  let committedStagedOnly = true
  if (stagedNames.length === 0) {
    if (args.stageAllIfIndexEmpty === false) {
      throw new Error('No staged changes to commit')
    }
    await runTaskFolderGit(member.checkoutPath, ['add', '-A'])
    committedStagedOnly = false
  }

  await runTaskFolderGit(member.checkoutPath, ['commit', '-m', trimmedMessage])
  const hash = (
    await runTaskFolderGit(member.checkoutPath, ['rev-parse', '--short', 'HEAD'])
  ).trim()
  return { commitHash: hash, committedStagedOnly }
}

function normalizeRepoPath(rawPath: string): string {
  return rawPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '')
}

function buildComparePrUrl(remoteUrl: string, branch: string): string | null {
  const trimmed = remoteUrl.trim().replace(/^git\+/i, '')
  let protocol: 'http:' | 'https:' = 'https:'
  let host: string | undefined
  let repoPath: string | undefined

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        protocol = parsed.protocol
        // Use parsed.host (never userinfo) so embedded HTTPS credentials never leak into browser URLs.
        host = parsed.host.toLowerCase()
      } else if (parsed.protocol === 'ssh:' || parsed.protocol === 'git:') {
        host = normalizeForgeWebHost(parsed.hostname)
      } else {
        return null
      }
      repoPath = normalizeRepoPath(parsed.pathname)
    } catch {
      return null
    }
  } else {
    // Reject `@`, `?`, `#`, `\` inside host/path so malformed SCP remotes cannot inject userinfo or queries.
    const sshMatch = /^[^@/\s]+@(\[[^\]]+\]|[^:@/?#\\\s]+):([^?#\\\s]+)$/.exec(trimmed)
    host = sshMatch?.[1] ? normalizeForgeWebHost(sshMatch[1]) : undefined
    repoPath = sshMatch?.[2] ? normalizeRepoPath(sshMatch[2]) : undefined
  }
  if (!host || !repoPath) {
    return null
  }
  const encodedBranch = encodeURIComponent(branch)
  let candidate: string
  if (host.includes('gitlab')) {
    candidate = `${protocol}//${host}/${repoPath}/-/merge_requests/new?merge_request[source_branch]=${encodedBranch}`
  } else if (host.includes('bitbucket')) {
    candidate = `${protocol}//${host}/${repoPath}/pull-requests/new?source=${encodedBranch}`
  } else {
    candidate = `${protocol}//${host}/${repoPath}/compare/${encodedBranch}?expand=1`
  }
  try {
    const validated = new URL(candidate)
    if (
      (validated.protocol !== 'https:' && validated.protocol !== 'http:') ||
      validated.username ||
      validated.password
    ) {
      return null
    }
    return validated.toString()
  } catch {
    return null
  }
}

async function resolveFirstPublishRemote(checkoutPath: string, branch: string): Promise<string> {
  for (const key of [`branch.${branch}.pushRemote`, 'remote.pushDefault']) {
    const val = (
      await runTaskFolderGit(checkoutPath, ['config', '--get', key]).catch(() => '')
    ).trim()
    if (val === '.') {
      throw new Error(
        'Push destination is configured to the local repository ("."); configure a remote to publish.'
      )
    }
    if (val) {
      return val
    }
  }
  const branchRemote = (
    await runTaskFolderGit(checkoutPath, ['config', '--get', `branch.${branch}.remote`]).catch(
      () => ''
    )
  ).trim()
  if (branchRemote === '.') {
    throw new Error(
      'Branch remote is configured to the local repository ("."); configure a remote to publish.'
    )
  }
  if (branchRemote) {
    return branchRemote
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
    runTaskFolderGit(checkoutPath, ['config', '--get', `branch.${branch}.remote`]).catch(() => ''),
    runTaskFolderGit(checkoutPath, ['config', '--get', `branch.${branch}.merge`]).catch(() => '')
  ])
  return Boolean(remote.trim() && merge.trim())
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

export async function pushCompanionMember(args: {
  store: Pick<Store, 'getWorktreeMetaForHost'>
  worktreeId: string
  memberRootPath: string
}): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  const meta = readWorktreeMetaForHost(args.store, args.worktreeId, LOCAL_EXECUTION_HOST_ID)
  const members = meta?.taskFolderMembers ?? []
  const targetPath = path.resolve(args.memberRootPath)
  const member = members.find(
    (entry) => entry.kind === 'git' && path.resolve(entry.checkoutPath) === targetPath
  )
  if (!member) {
    throw new Error('Companion repository not found in this workspace')
  }
  const branch = (
    await runTaskFolderGit(member.checkoutPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
  ).trim()
  if (!branch || branch === 'HEAD') {
    throw new Error('Cannot push detached HEAD; checkout a branch first')
  }

  const configuredTarget = await resolveConfiguredGitPushTarget(async (gitArgs) => ({
    stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
  }))

  let effectiveRemote: string
  let destinationBranch = assertSafeGitArg(branch, 'branch')
  if (configuredTarget) {
    effectiveRemote = assertSafeGitArg(configuredTarget.remote, 'remote')
    const safeRefspec = assertSafeGitArg(configuredTarget.refspec, 'refspec')
    destinationBranch = extractDestinationBranch(safeRefspec, destinationBranch)
    await runTaskFolderGit(member.checkoutPath, [
      'push',
      '--end-of-options',
      effectiveRemote,
      safeRefspec
    ])
  } else {
    effectiveRemote = assertSafeGitArg(
      await resolveFirstPublishRemote(member.checkoutPath, destinationBranch),
      'remote'
    )
    const alreadyHasUpstream = await hasConfiguredUpstream(member.checkoutPath, destinationBranch)
    const pushArgs = alreadyHasUpstream
      ? ['push', '--end-of-options', effectiveRemote, `HEAD:${destinationBranch}`]
      : ['push', '-u', '--end-of-options', effectiveRemote, destinationBranch]
    await runTaskFolderGit(member.checkoutPath, pushArgs)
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
    compareUrl: remoteUrl ? buildComparePrUrl(remoteUrl, destinationBranch) : null
  }
}
