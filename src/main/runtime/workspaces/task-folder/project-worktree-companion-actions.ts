import fs from 'node:fs/promises'
import path from 'node:path'
import { gitReportedPath, literalPathspec } from '../../../git/source-control/git-pathspec'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getGitCurrentBranchNameStrict } from '../../../../shared/git/refs/git-current-branch'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { normalizeForgeWebHost } from '../../../../shared/git/remotes/git-remote-host-alias'
import { parseAzureDevOpsRepoRef } from '../../../azure-devops/repository-ref'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { assertSafeGitArg, runTaskFolderGit } from './task-folder-git'
import { readUntrackedTextPreview } from './companion-untracked-text-preview'

const MAX_DIFF_PREVIEW_BYTES = 48_000
// Desktop Store or a host runtime's store: both answer host-qualified worktree metadata.
type CompanionMetaStore = Parameters<typeof readWorktreeMetaForHost>[0]

/** A Git member checkout recorded in this host's Task Folder workspace, matched by its root path. */
export function findCompanionGitMember(
  store: CompanionMetaStore,
  worktreeId: string,
  memberRootPath: string
): TaskFolderMemberCheckout | undefined {
  const members =
    readWorktreeMetaForHost(store, worktreeId, LOCAL_EXECUTION_HOST_ID)?.taskFolderMembers ?? []
  const targetPath = path.resolve(memberRootPath)
  return members.find(
    (entry) => entry.kind === 'git' && path.resolve(entry.checkoutPath) === targetPath
  )
}

export async function commitCompanionMember(args: {
  store: CompanionMetaStore
  worktreeId: string
  memberRootPath: string
  message: string
  stageAllIfIndexEmpty?: boolean
}): Promise<{ commitHash: string; committedStagedOnly: boolean }> {
  const trimmedMessage = args.message.trim()
  if (!trimmedMessage) {
    throw new Error('Commit message is required')
  }
  const member = findCompanionGitMember(args.store, args.worktreeId, args.memberRootPath)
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
    // Why: Azure has no /compare/ page and ssh.dev.azure.com serves no web pages; it follows GitLab and Bitbucket because `_git` can appear in their paths.
    const azureWebBaseUrl = parseAzureDevOpsRepoRef(trimmed)?.webBaseUrl
    candidate = azureWebBaseUrl
      ? `${azureWebBaseUrl}/pullrequestcreate?sourceRef=${encodedBranch}`
      : `${protocol}//${host}/${repoPath}/compare/${encodedBranch}?expand=1`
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

export async function pushCompanionMember(args: {
  store: CompanionMetaStore
  worktreeId: string
  memberRootPath: string
}): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  const member = findCompanionGitMember(args.store, args.worktreeId, args.memberRootPath)
  if (!member) {
    throw new Error('Companion repository not found in this workspace')
  }
  const runMemberGit = async (gitArgs: string[]): Promise<{ stdout: string }> => ({
    stdout: await runTaskFolderGit(member.checkoutPath, gitArgs)
  })
  const branch = await getGitCurrentBranchNameStrict(runMemberGit)
  if (!branch) {
    throw new Error('Cannot push detached HEAD; checkout a branch first')
  }

  const resolution = await resolveConfiguredGitPushTarget(runMemberGit)
  if (resolution.kind === 'rejected') {
    throw new Error(resolution.message)
  }

  let effectiveRemote: string
  let destinationBranch = assertSafeGitArg(branch, 'branch')
  if (resolution.kind === 'target') {
    effectiveRemote = assertSafeGitArg(resolution.remote, 'remote')
    const safeRefspec = assertSafeGitArg(resolution.refspec, 'refspec')
    destinationBranch = extractDestinationBranch(safeRefspec, destinationBranch)
    await runTaskFolderGit(member.checkoutPath, [
      'push',
      '--end-of-options',
      effectiveRemote,
      safeRefspec
    ])
  } else {
    effectiveRemote = assertSafeGitArg(
      resolution.remote ??
        (await resolveFirstPublishRemote(member.checkoutPath, destinationBranch)),
      'remote'
    )
    const shouldSetUpstream =
      Boolean(resolution.remote) ||
      !(await hasConfiguredUpstream(member.checkoutPath, destinationBranch))
    const pushArgs = shouldSetUpstream
      ? ['push', '-u', '--end-of-options', effectiveRemote, `HEAD:refs/heads/${destinationBranch}`]
      : ['push', '--end-of-options', effectiveRemote, `HEAD:${destinationBranch}`]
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

export async function getCompanionFileDiff(args: {
  store: CompanionMetaStore
  worktreeId: string
  memberRootPath: string
  filePath: string
  untracked?: boolean
}): Promise<{ diff: string }> {
  const member = findCompanionGitMember(args.store, args.worktreeId, args.memberRootPath)
  if (!member) {
    throw new Error('Repository not found in this workspace')
  }
  // Status paths are Git-reported; a POSIX backslash is part of the name, not a separator.
  const normalizedRel = gitReportedPath(args.filePath, member.checkoutPath, {}).replace(/^\.\//, '')
  if (
    !normalizedRel ||
    normalizedRel.startsWith('/') ||
    normalizedRel.split('/').some((seg) => seg === '..' || seg === '.git')
  ) {
    throw new Error('Invalid file path')
  }

  if (args.untracked) {
    const rootReal = await fs.realpath(member.checkoutPath)
    const candidate = path.join(rootReal, ...normalizedRel.split('/'))
    const fileReal = await fs.realpath(candidate)
    const rel = path.relative(rootReal, fileReal)
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('File path outside repository root')
    }
    const stat = await fs.stat(fileReal)
    const truncated = stat.size > MAX_DIFF_PREVIEW_BYTES
    const text = stat.isDirectory()
      ? null
      : await readUntrackedTextPreview(fileReal, MAX_DIFF_PREVIEW_BYTES, truncated)
    if (text === null) {
      return { diff: '' }
    }
    const suffix = truncated ? '\n... (file preview truncated)' : ''
    const lines = text.split('\n').map((line) => `+${line}`)
    return { diff: `--- /dev/null\n+++ b/${normalizedRel}\n${lines.join('\n')}${suffix}` }
  }

  const pathspec = literalPathspec(normalizedRel, member.checkoutPath, {})
  const [stagedDiff, unstagedDiff] = await Promise.all([
    runTaskFolderGit(member.checkoutPath, ['diff', '--cached', '--', pathspec]).catch(() => ''),
    runTaskFolderGit(member.checkoutPath, ['diff', '--', pathspec]).catch(() => '')
  ])
  const diff =
    stagedDiff.trim() && unstagedDiff.trim()
      ? `=== Staged (will be committed) ===\n${stagedDiff.trimEnd()}\n\n=== Unstaged (not in commit) ===\n${unstagedDiff.trimEnd()}`
      : stagedDiff.trim()
        ? stagedDiff
        : unstagedDiff
  const trimmed =
    diff.length > MAX_DIFF_PREVIEW_BYTES
      ? `${sliceAtCodeUnitLimit(diff, MAX_DIFF_PREVIEW_BYTES)}\n... (diff truncated)`
      : diff
  return { diff: trimmed }
}
