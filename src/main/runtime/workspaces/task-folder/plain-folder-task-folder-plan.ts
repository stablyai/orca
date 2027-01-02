import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { parseWslUncPath } from '#shared/file-access/wsl-paths'
import { WorktreeCreateCollisionError } from '#shared/new-workspace/worktree-create-collision'
import type { Store } from '../../../persistence/loading-store/store'
import { isWslBackedPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import {
  getBranchConflictKind,
  resolveBranchConflictOrFlatten
} from '../../../git/refs/resolution/repo-branch-conflict'
import { resolveLocalGitUsername } from '../../../git/repositories/git-username'
import { withStoredBranchPrefixCase } from '../../../workspaces/creation/stored-branch-prefix'
import { computeValidatedBranchName } from '../../../workspaces/creation/worktree-branch-name'
import {
  getWorktreeCreateCandidate,
  WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS
} from '../../../workspaces/creation/worktree-create-candidates'
import {
  computeWorktreePath,
  getWorktreePathSettings
} from '../../../workspaces/paths/worktree-logic'
import { resolveCreateWorkspaceRoot } from '../../../workspaces/creation/create-workspace-root'
import {
  clampTaskNameSegment,
  finishWorktreeBranchSegment,
  finishWorktreeNameSegment,
  getWorktreeNameGitPlatform,
  sanitizeWorktreeBranchSegments
} from '../../../workspaces/paths/worktree-name-sanitization'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'
import {
  resolveProjectPrimaryMembersForWorktree,
  type ProjectMultiMemberWorktreePlan,
  type ResolvedWorktreeMember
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

type MemberBases = { baseBranch?: string; memberBaseBranches?: Record<string, string> }

/** Each repo can store the prefix in another case, or hold a branch that blocks it as a folder. */
async function createMemberBranchResolver(
  { memberId, sourcePath }: ResolvedWorktreeMember,
  settings: PlainFolderTaskSettings,
  gitUsername: string | null,
  bases: MemberBases,
  hasPrefix: boolean
) {
  const wslDistro = parseWslUncPath(sourcePath)?.distro
  const gitOptions = wslDistro ? { wslDistro } : {}
  const memberSettings = hasPrefix
    ? await withStoredBranchPrefixCase(sourcePath, gitOptions, settings, gitUsername)
    : settings
  const baseBranch = bases.memberBaseBranches?.[memberId] || bases.baseBranch
  return async (nameWithPrefix: (settings: PlainFolderTaskSettings) => string) => ({
    memberId,
    ...(await resolveBranchConflictOrFlatten({
      branchName: nameWithPrefix(memberSettings),
      configuredBranchName: nameWithPrefix(settings),
      checkConflict: (candidate, configured) =>
        getBranchConflictKind(sourcePath, candidate, baseBranch, gitOptions, undefined, [
          candidate,
          configured
        ])
    }))
  })
}

/** Rejects reusing an existing workspace/task root or Git checkout as a nested parent folder. */
async function assertValidNestedTaskParent(
  taskParentDir: string,
  workspaceRoot: string,
  existingTaskRoots?: readonly string[]
): Promise<void> {
  if (
    normalizeRuntimePathForComparison(taskParentDir) ===
    normalizeRuntimePathForComparison(workspaceRoot)
  ) {
    return
  }
  const normalizedParent = normalizeRuntimePathForComparison(taskParentDir)
  const parentRealPath = await fs.realpath(taskParentDir).catch(() => null)
  const normalizedParentReal = parentRealPath
    ? normalizeRuntimePathForComparison(parentRealPath)
    : null
  for (const root of existingTaskRoots ?? []) {
    const trimmed = root.trim()
    if (!trimmed) {
      continue
    }
    if (normalizeRuntimePathForComparison(trimmed) === normalizedParent) {
      throw new Error(
        `Cannot nest workspace folder under "${taskParentDir}" because that path is already an existing workspace.`
      )
    }
    if (normalizedParentReal) {
      // Why: realpath on a WSL path can start a stopped distro, and string comparison above already catches identical paths.
      if (isWslBackedPath(trimmed)) {
        continue
      }
      const rootRealPath = await fs.realpath(trimmed).catch(() => null)
      if (
        rootRealPath &&
        normalizeRuntimePathForComparison(rootRealPath) === normalizedParentReal
      ) {
        throw new Error(
          `Cannot nest workspace folder under "${taskParentDir}" because that path is already an existing workspace.`
        )
      }
    }
  }
  const [hasTaskFolderMarker, hasGitMarker] = await Promise.all([
    fs
      .lstat(path.join(taskParentDir, '.orca-task-folder.json'))
      .then(() => true)
      .catch(() => false),
    fs
      .lstat(path.join(taskParentDir, '.git'))
      .then(() => true)
      .catch(() => false)
  ])
  if (hasTaskFolderMarker || hasGitMarker) {
    throw new Error(
      `Cannot nest workspace folder under "${taskParentDir}" because that path is already an existing workspace or Git checkout.`
    )
  }
}

/** Computes a unique TaskFolder root path under the configured workspace root for a plain-folder project. */
export async function resolvePlainFolderTaskRootPath(
  args: {
    repo: Repo
    settings: PlainFolderTaskSettings
    requestedName?: string
    branchNameOverride?: string
    gitUsername?: string
    companions?: readonly ResolvedWorktreeMember[]
    fallbackId: string
    workspaceRoot?: string
    existingTaskRoots?: readonly string[]
  } & MemberBases
): Promise<{
  taskRootPath: string
  branchName: string
  /** Per-repo spelling for generated branches. Explicit names use `branchName`. */
  memberBranchNames: Map<string, string>
}> {
  const pathSettings = getWorktreePathSettings(args.repo, args.settings)
  const workspaceRoot =
    args.workspaceRoot ?? (await resolveCreateWorkspaceRoot(args.repo, pathSettings))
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
  const gitUsername = args.gitUsername ?? null
  // Git members share the workspace root's filesystem.
  const gitPlatform = getWorktreeNameGitPlatform(workspaceRoot, {})
  const nameWithPrefix = (settings: PlainFolderTaskSettings, suffix: number): string => {
    const name = getWorktreeCreateCandidate(baseBranchName, suffix)
    return args.branchNameOverride
      ? name
      : computeValidatedBranchName(name, settings, gitUsername, gitPlatform)
  }
  const hasPrefix = nameWithPrefix(args.settings, 1) !== baseBranchName
  const gitMembers = args.branchNameOverride
    ? []
    : (args.companions ?? []).filter((companion) => companion.kind === 'git')
  const memberBranchResolvers = await Promise.all(
    gitMembers.map((member) =>
      createMemberBranchResolver(member, args.settings, gitUsername, args, hasPrefix)
    )
  )
  // Why: deriving the folder from the branch means two names that share a branch also share a folder,
  // so the shared suffix below keeps the branch unique in every Git member too.
  const baseSegment =
    finishWorktreeNameSegment(
      clampTaskNameSegment(baseBranchName.replaceAll('/', '-').toLowerCase()),
      process.platform
    ) || fallbackName

  const taskParentDir = path.dirname(
    computeWorktreePath(baseSegment, args.repo.path, pathSettings, workspaceRoot)
  )
  await assertValidNestedTaskParent(taskParentDir, workspaceRoot, args.existingTaskRoots)
  await fs.mkdir(taskParentDir, { recursive: true })
  let branchConflicts = 0
  for (let suffix = 1; ; suffix += 1) {
    const taskRootPath = computeWorktreePath(
      getWorktreeCreateCandidate(baseSegment, suffix),
      args.repo.path,
      pathSettings,
      workspaceRoot
    )
    try {
      // Exclusive mkdir atomically claims the directory so concurrent creates cannot share a root.
      await fs.mkdir(taskRootPath)
    } catch (error) {
      if (
        error &&
        typeof error === 'object' &&
        'code' in error &&
        error.code === 'EEXIST' &&
        suffix < 10_000
      ) {
        continue
      }
      throw error
    }
    const releaseClaim = () => fs.rmdir(taskRootPath).catch(() => undefined)
    const memberBranches = await Promise.all(
      memberBranchResolvers.map((resolve) =>
        resolve((settings) => nameWithPrefix(settings, suffix))
      )
    ).catch(async (error: unknown) => {
      await releaseClaim()
      throw error
    })
    const taken = memberBranches.find((member) => member.conflict)
    if (!taken) {
      return {
        taskRootPath,
        branchName: memberBranches[0]?.branchName ?? nameWithPrefix(args.settings, suffix),
        memberBranchNames: new Map(
          memberBranches.map((member) => [member.memberId, member.branchName])
        )
      }
    }
    await releaseClaim()
    branchConflicts += 1
    if (branchConflicts === WORKTREE_CREATE_MAX_SUFFIX_ATTEMPTS) {
      throw new WorktreeCreateCollisionError(
        `Branch "${taken.branchName}" already exists ${taken.conflict === 'local' ? 'locally' : 'on a remote'}.`
      )
    }
  }
}

/** Materializes a plain-folder multi-repo TaskFolder when the folder repo belongs to a local multi-repo Project; returns null otherwise. */
export async function maybeMaterializePlainFolderTaskFolder(args: {
  store: Parameters<typeof resolveProjectPrimaryMembersForWorktree>[0] &
    Partial<Pick<Store, 'getAllWorktreeMeta' | 'getFolderWorkspaces'>>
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
  const workspaceRoot = await resolveCreateWorkspaceRoot(
    args.repo,
    getWorktreePathSettings(args.repo, args.settings)
  )
  assertTaskFolderGitMembersShareRootFilesystem(plan, () => workspaceRoot)
  await assertTaskFolderInitialCommits(plan, args)
  const gitUsername =
    !args.branchNameOverride && args.settings.branchPrefix === 'git-username'
      ? await resolveMemberGitUsername(args.store, plan)
      : ''
  const existingTaskRoots = [
    ...Object.values(args.store.getAllWorktreeMeta?.() ?? {}).flatMap((meta) =>
      meta.taskFolderRoot?.trim() ? [meta.taskFolderRoot.trim()] : []
    ),
    ...(args.store.getFolderWorkspaces?.() ?? []).map((workspace) => workspace.folderPath)
  ]
  const { taskRootPath, branchName, memberBranchNames } = await resolvePlainFolderTaskRootPath({
    repo: args.repo,
    settings: args.settings,
    requestedName: args.requestedName,
    branchNameOverride: args.branchNameOverride,
    gitUsername,
    companions: plan.companions,
    baseBranch: args.baseBranch,
    memberBaseBranches: args.memberBaseBranches,
    fallbackId: args.fallbackId,
    workspaceRoot,
    existingTaskRoots
  })
  return materializePlainFolderTaskFolder({
    plan,
    taskRootPath,
    branchName,
    memberBranchNames,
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
