import { selectTaskMembers } from './select-task-members'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '#shared/repository/repo-types'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '#shared/project/task-folder/task-folder-types'
import {
  copyCompanionIncludedFiles,
  copyWorktreeIncludedFiles,
  readWorktreeIncludeFromOrcaYaml
} from './task-folder-include-copy'
import {
  addTaskFolderGitMember,
  rollbackTaskFolderItems,
  runTaskFolderGit,
  type TaskFolderRollbackItem
} from './task-folder-git'
import type { CompanionRepo } from '../../../workspaces/creation/worktree-create-candidates'
import { linkNestedCompanion } from './link-nested-companion'
import { assignUniqueSegments } from './member-folder-names'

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

/** Returns a multi-member plan for Git-rooted projects with 2+ members, or plain-folder projects with 1+ Git member. */
export function resolveProjectPrimaryMembersForWorktree(
  store: Pick<Store, 'getProjects' | 'getProjectHostSetups' | 'getRepos' | 'getRepo'>,
  repo: Repo,
  { selectedGitMemberIds }: { selectedGitMemberIds?: readonly string[] } = {}
): ProjectMultiMemberWorktreePlan | null {
  const anchorHostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === anchorHostId))
  const project = setup && store.getProjects().find((entry) => entry.id === setup.projectId)
  const members = selectTaskMembers(repo, project?.members, selectedGitMemberIds)
  const folderAnchor = isFolderRepo(repo)
  if (!project || !members || (!folderAnchor && members.length <= 1 && !selectedGitMemberIds)) {
    return null
  }
  if (folderAnchor && !members.some((member) => member.kind === 'git')) {
    return null
  }

  const resolved: Omit<ResolvedWorktreeMember, 'segment'>[] = []
  let anchorIndex = -1

  const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
  for (const member of members) {
    const linkedRepo = member.repoId
      ? (store
          .getRepos()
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
  if (companions.length === 0 && !selectedGitMemberIds) {
    return null
  }
  if (folderAnchor && !companions.some((companion) => companion.kind === 'git')) {
    return null
  }

  return { projectId: project.id, anchor, companions }
}

/** Repos that check out the anchor's generated branch name, so it must suit them all; none for a chosen name. */
export function companionsSharingBranchName(
  plan: ProjectMultiMemberWorktreePlan | null,
  request: { branchNameOverride?: string; memberBaseBranches?: Record<string, string> }
): CompanionRepo[] {
  return (request.branchNameOverride ? [] : (plan?.companions ?? []))
    .filter((companion) => companion.kind === 'git')
    .map(({ memberId, sourcePath, defaultBaseBranch }) => ({
      path: sourcePath,
      baseBranch: request.memberBaseBranches?.[memberId]?.trim() || defaultBaseBranch
    }))
}

export async function materializeCompanionMembersForWorktree(args: {
  plan: ProjectMultiMemberWorktreePlan
  taskRootPath: string
  anchorCheckoutPath: string
  branchName: string
  memberBaseBranches?: Record<string, string>
  refreshRemoteBase?: boolean
}): Promise<{
  taskFolderId: string
  staleBaseWarning?: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
}> {
  const { plan, taskRootPath, anchorCheckoutPath, branchName, memberBaseBranches } = args
  const warnings: string[] = []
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

      const baseRef = await addTaskFolderGitMember({
        repoPath: companion.sourcePath,
        memberDisplayName: companion.displayName,
        memberOverrideBase: memberBaseBranches?.[companion.memberId],
        memberDefaultBase: companion.defaultBaseBranch,
        memberDefaultRemote: companion.defaultRemote,
        refreshRemoteBase: args.refreshRemoteBase,
        onWarning: (warning) => warnings.push(warning),
        checkoutPath,
        branchName
      })
      rollbacks.push({
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        createdBranch: branchName
      })

      await copyCompanionIncludedFiles(companion.sourcePath, checkoutPath)
      await linkNestedCompanion(
        plan.anchor.sourcePath,
        anchorCheckoutPath,
        companion.sourcePath,
        checkoutPath
      )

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
        ...(baseRef ? { baseRef } : {}),
        ...(gitdirPath ? { gitdirPath } : {}),
        ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
        branchCreatedByOrca: true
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
    return {
      ...(warnings.length ? { staleBaseWarning: warnings.join(' ') } : {}),
      taskFolderId,
      taskFolderRoot: taskRootPath,
      members
    }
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
