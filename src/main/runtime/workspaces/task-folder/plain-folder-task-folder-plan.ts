import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveLocalGitUsername } from '../../../git/repositories/git-username'
import { computeValidatedBranchName } from '../../../workspaces/creation/worktree-branch-name'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import {
  clampTaskNameSegment,
  finishWorktreeBranchSegment,
  finishWorktreeNameSegment,
  getWorktreeNameGitPlatform,
  sanitizeWorktreeBranchSegments
} from '../../../workspaces/paths/worktree-name-sanitization'
import { foldLatinAccents } from '../../../../shared/text/latin-accent-folding'
import {
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan
} from './project-worktree-companion-members'
import { assertTaskFolderInitialCommits } from './task-folder-initial-commits'
import { assertTaskFolderGitMembersShareRootFilesystem } from './task-folder-wsl-member-placement'
import { materializePlainFolderTaskFolder } from './plain-folder-task-folder'
import { cleanupCompanionMembersForWorktree } from './project-worktree-companion-cleanup'

type PlainFolderTaskSettings = Parameters<typeof getWorktreePathSettings>[1] &
  Parameters<typeof computeValidatedBranchName>[1] & {
    refreshLocalBaseRefOnWorktreeCreate?: boolean
  }

/** The plain parent folder has no Git remote, so the username comes from the first Git member. */
async function resolveMemberGitUsername(
  store: Pick<Parameters<typeof resolveProjectPrimaryMembersForWorktree>[0], 'getRepo'>,
  plan: ProjectMultiMemberWorktreePlan
): Promise<string> {
  const member = plan.companions.find((companion) => companion.kind === 'git')
  if (!member) {
    return ''
  }
  const memberRepo = member.repoId ? store.getRepo(member.repoId) : undefined
  return resolveLocalGitUsername({
    id: member.memberId,
    path: member.sourcePath,
    gitUsername: memberRepo?.gitUsername
  })
}

/** Computes a unique TaskFolder root path under the configured workspace root for a plain-folder project. */
export async function resolvePlainFolderTaskRootPath(args: {
  repo: Repo
  settings: PlainFolderTaskSettings
  requestedName?: string
  branchNameOverride?: string
  gitUsername?: string
  fallbackId: string
}): Promise<{ taskRootPath: string; branchName: string }> {
  const pathSettings = getWorktreePathSettings(args.repo, args.settings)
  const workspaceRoot = computeWorkspaceRoot(args.repo.path, pathSettings)
  const shortId = args.fallbackId.replaceAll(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'task'
  const fallbackName = `workspace-${shortId}`
  const baseBranchName =
    sanitizeWorktreeBranchSegments(foldLatinAccents(args.requestedName ?? ''), process.platform)
      .split('/')
      .map((segment) =>
        finishWorktreeBranchSegment(clampTaskNameSegment(segment), process.platform)
      )
      .filter(Boolean)
      .join('/') || fallbackName
  const prefixedBranchName = args.branchNameOverride
    ? baseBranchName
    : computeValidatedBranchName(
        baseBranchName,
        args.settings,
        args.gitUsername ?? null,
        // Git members share the workspace root's filesystem.
        getWorktreeNameGitPlatform(workspaceRoot, {})
      )
  // Why: deriving the folder from the branch means two names that share a branch also share a folder,
  // so the EEXIST suffix below keeps the branch unique in every Git member too.
  const baseSegment =
    finishWorktreeNameSegment(
      clampTaskNameSegment(baseBranchName.replaceAll('/', '-').toLowerCase()),
      process.platform
    ) || fallbackName

  await fs.mkdir(workspaceRoot, { recursive: true })
  let candidate = path.join(workspaceRoot, baseSegment)
  let branchName = prefixedBranchName
  let suffix = 2
  while (true) {
    try {
      // Exclusive mkdir atomically claims the directory so concurrent creates cannot share a root.
      await fs.mkdir(candidate)
      return { taskRootPath: candidate, branchName }
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'EEXIST' &&
        suffix < 10_000
      ) {
        candidate = path.join(workspaceRoot, `${baseSegment}-${suffix}`)
        branchName = `${prefixedBranchName}-${suffix}`
        suffix += 1
        continue
      }
      throw error
    }
  }
}

/** Materializes a plain-folder multi-repo TaskFolder when the folder repo belongs to a local multi-repo Project; returns null otherwise. */
export async function maybeMaterializePlainFolderTaskFolder(args: {
  store: Parameters<typeof resolveProjectPrimaryMembersForWorktree>[0]
  repo: Repo
  settings: PlainFolderTaskSettings
  requestedName?: string
  branchNameOverride?: string
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  selectedGitMemberIds?: string[]
  fallbackId: string
}): Promise<{
  taskFolderId: string
  warning?: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
} | null> {
  if (getRepoExecutionHostId(args.repo) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const plan = resolveProjectPrimaryMembersForWorktree(args.store, args.repo, args)
  if (!plan) {
    return null
  }
  assertTaskFolderGitMembersShareRootFilesystem(plan, () =>
    computeWorkspaceRoot(args.repo.path, getWorktreePathSettings(args.repo, args.settings))
  )
  await assertTaskFolderInitialCommits(plan, args)
  const gitUsername =
    !args.branchNameOverride && args.settings.branchPrefix === 'git-username'
      ? await resolveMemberGitUsername(args.store, plan)
      : ''
  const { taskRootPath, branchName } = await resolvePlainFolderTaskRootPath({
    repo: args.repo,
    settings: args.settings,
    requestedName: args.requestedName,
    branchNameOverride: args.branchNameOverride,
    gitUsername,
    fallbackId: args.fallbackId
  })
  return materializePlainFolderTaskFolder({
    plan,
    taskRootPath,
    branchName,
    baseBranch: args.baseBranch,
    refreshRemoteBase: args.settings.refreshLocalBaseRefOnWorktreeCreate,
    memberBaseBranches: args.memberBaseBranches
  })
}

export function taskFolderMetaFields(
  materialized: {
    taskFolderId: string
    taskFolderRoot: string
    members: TaskFolderMemberCheckout[]
  } | null,
  preferredDisplayName?: string
): Partial<{
  taskFolderId: string
  taskFolderRoot: string
  taskFolderMembers: TaskFolderMemberCheckout[]
  displayName: string
}> {
  const displayName =
    preferredDisplayName || (materialized ? path.basename(materialized.taskFolderRoot) : '')
  return {
    ...(preferredDisplayName !== undefined ? { displayName } : {}),
    ...(materialized
      ? {
          taskFolderId: materialized.taskFolderId,
          taskFolderRoot: materialized.taskFolderRoot,
          taskFolderMembers: materialized.members
        }
      : {})
  }
}

/** Runs `persist` and rolls back a materialized plain-folder TaskFolder if persistence throws. */
export async function persistWithTaskFolderRollback<T>(
  materialized: { taskFolderRoot: string; members: TaskFolderMemberCheckout[] } | null,
  persist: () => T
): Promise<T> {
  try {
    return persist()
  } catch (error) {
    if (materialized) {
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: materialized.taskFolderRoot,
        members: materialized.members,
        anchorCheckoutPath: '',
        force: true,
        forceBranchDelete: true,
        deleteBranch: true
      }).catch(() => undefined)
    }
    throw error
  }
}
