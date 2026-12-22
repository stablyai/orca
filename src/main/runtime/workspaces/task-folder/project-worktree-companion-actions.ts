import fs from 'node:fs/promises'
import path from 'node:path'
import {
  assertMemberIdentity,
  reviewedStatus,
  prepareReviewedCommit
} from './reviewed-member-action'
import { gitReportedPath, literalPathspec } from '../../../git/source-control/git-pathspec'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getGitCurrentBranchNameStrict } from '../../../../shared/git/refs/git-current-branch'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { buildComparePrUrl } from './companion-compare-url'
import { readWorktreeMetaForHost } from '../../../persistence/host-qualified-worktree-meta'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { sliceAtCodeUnitLimit } from '../../../../shared/text/surrogate-safe-text-slice'
import { assertSafeGitArg, runTaskFolderGit } from './task-folder-git'
import { readUntrackedTextPreview } from './companion-untracked-text-preview'
import { guardWslUncPathAccess } from '../../../wsl/filesystem/wsl-unc-access-gate'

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

/** Only a user act (commit, push, a diff's open or Retry) may wake the member's stopped WSL distro (E9). */
const onMember = <T>(member: TaskFolderMemberCheckout, wake: boolean, act: () => Promise<T>) =>
  guardWslUncPathAccess(member.checkoutPath, act, { wake })

export async function commitCompanionMember(args: {
  store: CompanionMetaStore
  worktreeId: string
  memberRootPath: string
  message: string
  expectedStatus?: string
  selectedPaths?: string[]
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

  return onMember(member, true, async () => {
    const committedStagedOnly = await prepareReviewedCommit(member, args)
    await assertMemberIdentity(member)
    await runTaskFolderGit(member.checkoutPath, ['commit', '-m', trimmedMessage])
    const hash = await runTaskFolderGit(member.checkoutPath, ['rev-parse', '--short', 'HEAD'])
    return { commitHash: hash, committedStagedOnly }
  })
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
  expectedStatus?: string
}): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  const member = findCompanionGitMember(args.store, args.worktreeId, args.memberRootPath)
  if (!member) {
    throw new Error('Companion repository not found in this workspace')
  }
  return onMember(member, true, () => pushFoundCompanionMember(member, args.expectedStatus))
}

async function pushFoundCompanionMember(
  member: TaskFolderMemberCheckout,
  expectedStatus: string | undefined
): Promise<{ branch: string; remote: string; compareUrl: string | null }> {
  await assertMemberIdentity(member)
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

function checkedDiffPath(filePath: string, root: string): string {
  // Status paths are Git-reported; a POSIX backslash is part of the name, not a separator.
  const normalizedRel = gitReportedPath(filePath, root, {}).replace(/^\.\//, '')
  if (
    !normalizedRel ||
    normalizedRel.startsWith('/') ||
    normalizedRel.split('/').some((seg) => seg === '..' || seg === '.git')
  ) {
    throw new Error('Invalid file path')
  }

  return normalizedRel
}

export async function getCompanionFileDiff(args: {
  store: CompanionMetaStore
  worktreeId: string
  memberRootPath: string
  filePath: string
  oldPath?: string
  untracked?: boolean
  wakeWslDistro?: boolean
}): Promise<{ diff: string }> {
  const member = findCompanionGitMember(args.store, args.worktreeId, args.memberRootPath)
  if (!member) {
    throw new Error('Repository not found in this workspace')
  }
  return onMember(member, args.wakeWslDistro === true, async () => {
    await assertMemberIdentity(member)
    const normalizedRel = checkedDiffPath(args.filePath, member.checkoutPath)
    if (args.untracked) {
      const rootReal = await fs.realpath(member.checkoutPath)
      const candidate = path.join(rootReal, ...normalizedRel.split('/'))
      // Resolve parent links for containment, but preview a final symlink as Git stores it.
      const parent = await fs.realpath(path.dirname(candidate))
      const fileReal = path.join(parent, path.basename(candidate))
      const rel = path.relative(rootReal, fileReal)
      if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
        throw new Error('File path outside repository root')
      }
      const stat = await fs.lstat(fileReal)
      const truncated = stat.size > MAX_DIFF_PREVIEW_BYTES
      const text = stat.isSymbolicLink()
        ? await fs.readlink(fileReal)
        : stat.isFile()
          ? await readUntrackedTextPreview(fileReal, MAX_DIFF_PREVIEW_BYTES, truncated, stat)
          : null
      if (text === null) {
        return { diff: '' }
      }
      const suffix = truncated ? '\n... (file preview truncated)' : ''
      // As in Git, a final newline ends the last line; it must not render as one more empty row.
      const lines = (text ? text.replace(/\n$/, '').split('\n') : []).map((line) => `+${line}`)
      return { diff: `--- /dev/null\n+++ b/${normalizedRel}\n${lines.join('\n')}${suffix}` }
    }

    const pathspec = literalPathspec(normalizedRel, member.checkoutPath, {})
    const stagedPaths = [pathspec]
    if (args.oldPath) {
      stagedPaths.push(
        literalPathspec(checkedDiffPath(args.oldPath, member.checkoutPath), member.checkoutPath, {})
      )
    }
    const [stagedDiff, unstagedDiff] = await Promise.all([
      runTaskFolderGit(member.checkoutPath, [
        '-c',
        'core.quotePath=false',
        '-c',
        'diff.mnemonicPrefix=false',
        '-c',
        'diff.noprefix=false',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--cached',
        '--',
        ...stagedPaths
      ]),
      runTaskFolderGit(member.checkoutPath, [
        '-c',
        'core.quotePath=false',
        '-c',
        'diff.mnemonicPrefix=false',
        '-c',
        'diff.noprefix=false',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--',
        pathspec
      ])
    ])
    const diff =
      stagedDiff.trim() && unstagedDiff.trim()
        ? `=== Staged (will be committed) ===\n${stagedDiff.trimEnd()}\n\n=== Unstaged (not in commit) ===\n${unstagedDiff.trimEnd()}`
        : stagedDiff.trim()
          ? stagedDiff
          : unstagedDiff
    const trimmed =
      diff.length > MAX_DIFF_PREVIEW_BYTES
        ? `${sliceAtCodeUnitLimit(diff, MAX_DIFF_PREVIEW_BYTES).replace(/\n$/, '')}\n... (diff truncated)`
        : diff
    return { diff: trimmed }
  })
}
