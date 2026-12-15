import { resolveWorkspaceMembers, type TaskMemberSelection } from './select-task-members'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  getRepoExecutionHostId,
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Store } from '../../../persistence/loading-store/store'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import {
  copyWorktreeIncludedFiles,
  readWorktreeIncludeFromOrcaYaml
} from './task-folder-include-copy'
import { resolveLocalWorktreeBaseRef } from '../../../git/worktrees/creation/worktree-base-ref-probe'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { taskFolderCreationBase } from './task-folder-git'
import { materializeTaskCompanions } from './materialize-task-companions'
import { rollbackTaskFolderItems, type TaskFolderRollbackItem } from './task-folder-rollback'
import {
  linkNestedCompanion,
  type NestedCompanionLink,
  rollbackNestedLinks
} from './link-nested-companion'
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
  store: {
    getProjects?: Store['getProjects']
    getProjectHostSetups?: Store['getProjectHostSetups']
    getRepos?: Store['getRepos']
    getRepo: Store['getRepo']
  },
  repo: Repo,
  selection: TaskMemberSelection = {}
): ProjectMultiMemberWorktreePlan | null {
  const anchorHostId = getRepoExecutionHostId(repo)
  const setup = store
    .getProjectHostSetups?.()
    .find((entry) => entry.repoId === repo.id && (!entry.hostId || entry.hostId === anchorHostId))
  const project = setup && store.getProjects?.().find((entry) => entry.id === setup.projectId)
  const repos = store.getRepos?.()
  const members = resolveWorkspaceMembers(repo, project, selection, repos)
  const folderAnchor = isFolderRepo(repo)
  if (
    !project ||
    !members ||
    (!folderAnchor &&
      members.length <= 1 &&
      !selection.selectedGitMemberIds &&
      !selection.additionalRepoIds)
  ) {
    return null
  }
  if (folderAnchor && !members.some((member) => member.kind === 'git')) {
    return null
  }

  const resolved: Omit<ResolvedWorktreeMember, 'segment'>[] = []
  let anchorIndex = -1

  const onHost = (candidate: Repo) =>
    anchorHostId === LOCAL_EXECUTION_HOST_ID
      ? isRepoOnCatalogHost(candidate)
      : getRepoExecutionHostId(candidate) === anchorHostId
  if (!onHost(repo)) {
    throw new Error('Cannot verify the project host.')
  }
  const byId = new Map<string, Repo>()
  for (const candidate of repos ?? []) {
    if (onHost(candidate)) {
      const existing = byId.get(candidate.id)
      if (!existing || (isFolderRepo(existing) && !isFolderRepo(candidate))) {
        byId.set(candidate.id, candidate)
      }
    }
  }
  const normalizedRepoPath = normalizeRuntimePathForComparison(repo.path)
  for (const member of members) {
    const linkedRepo = member.repoId
      ? (byId.get(member.repoId) ?? (repos ? undefined : store.getRepo(member.repoId)))
      : undefined
    if (member.repoId && !linkedRepo) {
      throw new Error(
        `Project member "${member.displayName}" (${member.repoId}) is not registered on this host`
      )
    }
    if (linkedRepo && !onHost(linkedRepo)) {
      throw new Error(
        `Project member "${member.displayName}" belongs to a different host than "${repo.displayName}"`
      )
    }
    if (linkedRepo && member.kind === 'git' && isFolderRepo(linkedRepo)) {
      throw new Error(`Project member "${member.displayName}" is no longer a Git repository.`)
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
  if (companions.length === 0 && !selection.selectedGitMemberIds) {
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
  anchorBaseRef?: string
  branchName: string
  memberBaseBranches?: Record<string, string>
  refreshRemoteBase?: boolean
}): Promise<{
  taskFolderId: string
  staleBaseWarning?: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
  nestedLinks: NestedCompanionLink[]
}> {
  const { plan, taskRootPath, anchorCheckoutPath, branchName, memberBaseBranches } = args
  const taskFolderId = crypto.randomUUID()
  const anchorBase = args.anchorBaseRef
    ? await resolveLocalWorktreeBaseRef(plan.anchor.sourcePath, args.anchorBaseRef, {
        wslDistro: parseWslUncPath(plan.anchor.sourcePath)?.distro
      })
        .then((ref) => taskFolderCreationBase(plan.anchor.sourcePath, ref))
        .catch(() => undefined)
    : undefined
  const members: TaskFolderMemberCheckout[] = [
    {
      memberId: plan.anchor.memberId,
      displayName: plan.anchor.displayName,
      kind: plan.anchor.kind,
      sourcePath: plan.anchor.sourcePath,
      checkoutPath: anchorCheckoutPath,
      relativePath: plan.anchor.segment,
      ...(plan.anchor.repoId ? { repoId: plan.anchor.repoId } : {}),
      branch: branchName,
      ...(anchorBase ? { baseRef: anchorBase } : {})
    }
  ]
  const rollbacks: TaskFolderRollbackItem[] = []
  const nestedLinks: NestedCompanionLink[] = []

  try {
    // Also copy anchor repo's orca.yaml worktree.include files if configured.
    const anchorInclude = await readWorktreeIncludeFromOrcaYaml(plan.anchor.sourcePath)
    await copyWorktreeIncludedFiles(plan.anchor.sourcePath, anchorCheckoutPath, anchorInclude)

    const {
      members: companions,
      extraRoots,
      warnings
    } = await materializeTaskCompanions({
      companions: plan.companions,
      relativePath: (companion) => companion.segment,
      taskRootPath,
      branchName,
      memberBaseBranches,
      refreshRemoteBase: args.refreshRemoteBase,
      rollbacks
    })
    for (const companion of companions) {
      if (companion.kind === 'git') {
        const link = await linkNestedCompanion(
          plan.anchor.sourcePath,
          anchorCheckoutPath,
          companion.sourcePath,
          companion.checkoutPath
        )
        if (link) {
          nestedLinks.push(link)
          companion.linkedInsideAnchor = true
        }
      }
      members.push(companion)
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
      { encoding: 'utf8', flag: 'wx' }
    )
    return {
      ...(warnings.length ? { staleBaseWarning: warnings.join(' ') } : {}),
      taskFolderId,
      taskFolderRoot: taskRootPath,
      nestedLinks,
      members
    }
  } catch (error) {
    await rollbackNestedLinks(nestedLinks)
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
