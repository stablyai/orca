import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  computeWorkspaceRoot,
  getWorktreePathSettings
} from '../../../ipc/worktrees/paths/worktree-logic'
import {
  resolveProjectPrimaryMembersForWorktree,
  type ResolvedWorktreeMember
} from './project-worktree-companion-members'
import { materializePlainFolderTaskFolder } from './plain-folder-task-folder'
import { cleanupCompanionMembersForWorktree } from './project-worktree-companion-cleanup'

type WorktreePathSettingsInput = Parameters<typeof getWorktreePathSettings>[1]

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath)
    return true
  } catch {
    return false
  }
}

function sanitizeWorkspaceSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[\\/\s]+/g, '-')
    .replaceAll(/[^a-z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
  return cleaned || fallback
}

function sanitizeBranchName(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replaceAll(/\s+/g, '-')
    .replaceAll(/[^a-zA-Z0-9._/-]+/g, '-')
    .replaceAll(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '')
    .replace(/^-+|-+$/g, '')
  return cleaned || fallback
}

/** Computes a unique TaskFolder root path under the configured workspace root for a plain-folder project. */
export async function resolvePlainFolderTaskRootPath(args: {
  repo: Repo
  settings: WorktreePathSettingsInput
  requestedName?: string
  fallbackId: string
}): Promise<{ taskRootPath: string; branchName: string }> {
  const pathSettings = getWorktreePathSettings(args.repo, args.settings)
  const workspaceRoot = computeWorkspaceRoot(args.repo.path, pathSettings)
  const shortId = args.fallbackId.replaceAll(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'task'
  const baseSegment = sanitizeWorkspaceSegment(args.requestedName ?? '', `workspace-${shortId}`)
  const baseBranchName = sanitizeBranchName(args.requestedName ?? '', `workspace-${shortId}`)

  await fs.mkdir(workspaceRoot, { recursive: true })
  let candidate = path.join(workspaceRoot, baseSegment)
  let branchName = baseBranchName
  let suffix = 2
  while (await pathExists(candidate)) {
    candidate = path.join(workspaceRoot, `${baseSegment}-${suffix}`)
    branchName = `${baseBranchName}-${suffix}`
    suffix += 1
  }
  return { taskRootPath: candidate, branchName }
}

function pathsOverlap(left: string, right: string): boolean {
  const a = left.toLowerCase()
  const b = right.toLowerCase()
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

export function resolvePlainFolderMemberRelativePath(
  anchorPath: string,
  member: ResolvedWorktreeMember,
  usedPaths: Set<string>
): string {
  const normalizedAnchor = path.resolve(anchorPath)
  const normalizedMember = path.resolve(member.sourcePath)
  const rel = path.relative(normalizedAnchor, normalizedMember)
  const isInsideAnchor =
    Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel) && rel !== '.'
  const preferred = isInsideAnchor ? rel.replaceAll('\\', '/') : member.segment
  const hasOverlap = (candidate: string): boolean => {
    for (const existing of usedPaths) {
      if (pathsOverlap(candidate, existing)) {
        return true
      }
    }
    return false
  }
  const base = hasOverlap(preferred) ? member.segment : preferred
  let candidate = base
  let suffix = 2
  while (hasOverlap(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }
  usedPaths.add(candidate.toLowerCase())
  return candidate
}

/** Materializes a plain-folder multi-repo TaskFolder when the folder repo belongs to a local multi-repo Project; returns null otherwise. */
export async function maybeMaterializePlainFolderTaskFolder(args: {
  store: Parameters<typeof resolveProjectPrimaryMembersForWorktree>[0]
  repo: Repo
  settings: WorktreePathSettingsInput
  requestedName?: string
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  fallbackId: string
}): Promise<{
  taskFolderId: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
} | null> {
  if (getRepoExecutionHostId(args.repo) !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const plan = resolveProjectPrimaryMembersForWorktree(args.store, args.repo)
  if (!plan) {
    return null
  }
  const { taskRootPath, branchName } = await resolvePlainFolderTaskRootPath({
    repo: args.repo,
    settings: args.settings,
    requestedName: args.requestedName,
    fallbackId: args.fallbackId
  })
  return materializePlainFolderTaskFolder({
    plan,
    taskRootPath,
    branchName,
    baseBranch: args.baseBranch,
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
