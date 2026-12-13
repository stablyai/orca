import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import {
  copyCompanionIncludedFiles,
  copyWorktreeIncludedFiles,
  readWorktreeIncludeFromOrcaYaml
} from './task-folder-include-copy'
import {
  assertSafeGitArg,
  resolveTaskFolderMemberBaseRef,
  rollbackTaskFolderItems,
  runTaskFolderGit,
  taskFolderBranchExists,
  type TaskFolderRollbackItem
} from './task-folder-git'
import { trackSameNameRemoteBase } from '../../../git/worktrees/creation/worktree-add'

export type ResolvedWorktreeMember = {
  memberId: string
  displayName: string
  kind: 'git' | 'folder'
  sourcePath: string
  repoId?: string
  defaultRemote?: string
  defaultBaseBranch?: string
  segment: string
}

export type ProjectMultiMemberWorktreePlan = {
  projectId: string
  anchor: ResolvedWorktreeMember
  companions: ResolvedWorktreeMember[]
}

function sanitizeSegment(name: string, fallback: string): string {
  const cleaned = name
    .trim()
    .replaceAll(/[\\/]+/g, '-')
    .replaceAll(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
  return !cleaned || cleaned === '.git' ? fallback : cleaned
}

function assignUniqueSegments(
  members: Omit<ResolvedWorktreeMember, 'segment'>[]
): ResolvedWorktreeMember[] {
  const used = new Set<string>()
  return members.map((member, index) => {
    const base = sanitizeSegment(member.displayName, `member-${index + 1}`)
    let candidate = base
    let suffix = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    used.add(candidate.toLowerCase())
    return { ...member, segment: candidate }
  })
}

/** Returns a multi-member plan for Git-rooted projects with 2+ members, or plain-folder projects with 1+ Git member. */
export function resolveProjectPrimaryMembersForWorktree(
  store: {
    getProjects?: Store['getProjects']
    getProjectHostSetups?: Store['getProjectHostSetups']
    getRepos?: Store['getRepos']
    getRepo: Store['getRepo']
  },
  repo: Repo
): ProjectMultiMemberWorktreePlan | null {
  const anchorHostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups?.()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === anchorHostId))
  if (!setup) {
    return null
  }
  const project = store.getProjects?.().find((entry) => entry.id === setup.projectId)
  const folderAnchor = isFolderRepo(repo)
  if (!project?.members || (!folderAnchor && project.members.length <= 1)) {
    return null
  }
  if (folderAnchor && !project.members.some((member) => member.kind === 'git')) {
    return null
  }

  const resolved: Omit<ResolvedWorktreeMember, 'segment'>[] = []
  let anchorIndex = -1

  const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
  for (const member of project.members) {
    const linkedRepo = member.repoId
      ? (store
          .getRepos?.()
          .find(
            (candidate) =>
              candidate.id === member.repoId && getRepoExecutionHostId(candidate) === anchorHostId
          ) ?? store.getRepo(member.repoId))
      : undefined
    if (member.repoId && !linkedRepo) {
      throw new Error(
        `Project member "${member.displayName}" (${member.repoId}) is not registered on this host`
      )
    }
    if (linkedRepo && getRepoExecutionHostId(linkedRepo) !== anchorHostId) {
      throw new Error(
        `Project member "${member.displayName}" belongs to a different host than "${repo.displayName}"`
      )
    }
    if (!linkedRepo && member.sourcePath && member.sourceHostId !== anchorHostId) {
      throw new Error(
        `Project member "${member.displayName}" is a disk path not bound to this host`
      )
    }
    const sourcePath = linkedRepo ? linkedRepo.path : member.sourcePath
    if (!sourcePath) {
      throw new Error(`Project member "${member.displayName}" could not be resolved on this host`)
    }
    const isAnchor =
      member.repoId === repo.id ||
      normalizeRuntimePathForComparison(sourcePath) === normalizedRepoPath
    if (isAnchor && anchorIndex === -1) {
      anchorIndex = resolved.length
    }
    const memberDefaultBase = member.defaultBaseBranch ?? linkedRepo?.worktreeBaseRef
    resolved.push({
      memberId: member.id,
      displayName: member.displayName,
      kind: member.kind,
      sourcePath,
      ...(member.repoId ? { repoId: member.repoId } : {}),
      ...(member.defaultRemote ? { defaultRemote: member.defaultRemote } : {}),
      ...(memberDefaultBase ? { defaultBaseBranch: memberDefaultBase } : {})
    })
  }

  if (anchorIndex === -1) {
    anchorIndex = 0
    resolved.unshift({
      memberId: repo.id,
      displayName: repo.displayName,
      kind: folderAnchor ? 'folder' : 'git',
      sourcePath: repo.path,
      repoId: repo.id
    })
  }

  const withSegments = assignUniqueSegments(resolved)
  const anchor = withSegments[anchorIndex]
  const companions = withSegments.filter((_, idx) => idx !== anchorIndex)
  if (companions.length === 0) {
    return null
  }
  if (folderAnchor && !companions.some((companion) => companion.kind === 'git')) {
    return null
  }

  return { projectId: project.id, anchor, companions }
}

export async function materializeCompanionMembersForWorktree(args: {
  plan: ProjectMultiMemberWorktreePlan
  taskRootPath: string
  anchorCheckoutPath: string
  branchName: string
  memberBaseBranches?: Record<string, string>
}): Promise<{
  taskFolderId: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
}> {
  const { plan, taskRootPath, anchorCheckoutPath, branchName, memberBaseBranches } = args
  const taskFolderId = crypto.randomUUID()
  const members: TaskFolderMemberCheckout[] = [
    {
      memberId: plan.anchor.memberId,
      displayName: plan.anchor.displayName,
      kind: plan.anchor.kind,
      sourcePath: plan.anchor.sourcePath,
      checkoutPath: anchorCheckoutPath,
      relativePath: plan.anchor.segment,
      ...(plan.anchor.repoId ? { repoId: plan.anchor.repoId } : {}),
      branch: branchName
    }
  ]
  const extraRoots: string[] = []
  const rollbacks: TaskFolderRollbackItem[] = []

  try {
    // Also copy anchor repo's orca.yaml worktree.include files if configured.
    const anchorInclude = await readWorktreeIncludeFromOrcaYaml(plan.anchor.sourcePath)
    await copyWorktreeIncludedFiles(plan.anchor.sourcePath, anchorCheckoutPath, anchorInclude)

    for (const companion of plan.companions) {
      const checkoutPath = path.join(taskRootPath, companion.segment)
      await fs.mkdir(path.dirname(checkoutPath), { recursive: true })

      if (companion.kind === 'folder') {
        const linked = await fs
          .symlink(
            companion.sourcePath,
            checkoutPath,
            process.platform === 'win32' ? 'junction' : 'dir'
          )
          .then(() => true)
          .catch(() => false)
        if (linked) {
          rollbacks.push({ kind: 'folder', sourcePath: companion.sourcePath, checkoutPath })
        }
        members.push({
          memberId: companion.memberId,
          displayName: companion.displayName,
          kind: 'folder',
          sourcePath: companion.sourcePath,
          checkoutPath: linked ? checkoutPath : companion.sourcePath,
          relativePath: companion.segment
        })
        extraRoots.push(companion.sourcePath)
        continue
      }

      const safeBranchName = assertSafeGitArg(branchName, 'branch')
      const existingBranch = await taskFolderBranchExists(companion.sourcePath, safeBranchName)
      const resolvedBase = existingBranch
        ? undefined
        : await resolveTaskFolderMemberBaseRef({
            repoPath: companion.sourcePath,
            memberDisplayName: companion.displayName,
            memberOverrideBase: memberBaseBranches?.[companion.memberId],
            memberDefaultBase: companion.defaultBaseBranch,
            memberDefaultRemote: companion.defaultRemote
          })
      // Like the anchor, inherit no upstream except a same-name remote base (tracked below).
      const newBranchArgs = ['--no-track', '-b', safeBranchName, '--end-of-options', checkoutPath]
      const addArgs = existingBranch
        ? ['worktree', 'add', '--end-of-options', checkoutPath, safeBranchName]
        : ['worktree', 'add', ...newBranchArgs, ...(resolvedBase ? [resolvedBase] : [])]
      await runTaskFolderGit(companion.sourcePath, addArgs)
      rollbacks.push({
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        ...(!existingBranch ? { createdBranch: branchName } : {})
      })
      if (resolvedBase) {
        const wslDistro = parseWslUncPath(checkoutPath)?.distro
        await trackSameNameRemoteBase(
          checkoutPath,
          safeBranchName,
          resolvedBase,
          `refs/remotes/${resolvedBase}`,
          wslDistro ? { wslDistro } : {}
        )
      }

      await copyCompanionIncludedFiles(companion.sourcePath, checkoutPath)

      const rawGitDir = (
        await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-dir']).catch(() => '')
      ).trim()
      const gitdirPath = rawGitDir ? path.resolve(checkoutPath, rawGitDir) : undefined
      const markerStat = await fs.lstat(path.join(checkoutPath, '.git')).catch(() => null)
      const gitMarkerInode = markerStat ? `${markerStat.dev}:${markerStat.ino}` : undefined

      members.push({
        memberId: companion.memberId,
        displayName: companion.displayName,
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        relativePath: companion.segment,
        ...(companion.repoId ? { repoId: companion.repoId } : {}),
        branch: branchName,
        ...(gitdirPath ? { gitdirPath } : {}),
        ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
        branchCreatedByOrca: !existingBranch
      })
    }

    const now = Date.now()
    const record: TaskFolderRecord = {
      id: taskFolderId,
      projectId: plan.projectId,
      taskRootPath,
      branchName,
      members,
      extraRoots,
      createdAt: now,
      updatedAt: now
    }
    await fs.writeFile(
      path.join(taskRootPath, '.orca-task-folder.json'),
      JSON.stringify(record, null, 2),
      'utf8'
    )
    return { taskFolderId, taskFolderRoot: taskRootPath, members }
  } catch (error) {
    await rollbackTaskFolderItems(rollbacks, taskRootPath)
    throw error
  }
}

export {
  assertCompanionMembersCleanForRemoval,
  assertStoredWorktreeCompanionsClean,
  cleanupCompanionMembersForWorktree,
  cleanupStoredWorktreeCompanions
} from './project-worktree-companion-cleanup'
