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
  const branchName = sanitizeBranchName(args.requestedName ?? '', `workspace-${shortId}`)

  await fs.mkdir(workspaceRoot, { recursive: true })
  let candidate = path.join(workspaceRoot, baseSegment)
  let suffix = 2
  while (await pathExists(candidate)) {
    candidate = path.join(workspaceRoot, `${baseSegment}-${suffix}`)
    suffix += 1
  }
  return { taskRootPath: candidate, branchName }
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
  const candidateBase = isInsideAnchor ? rel.replaceAll('\\', '/') : member.segment
  let candidate = candidateBase
  let suffix = 2
  while (usedPaths.has(candidate.toLowerCase())) {
    candidate = `${candidateBase}-${suffix}`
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
    baseBranch: args.baseBranch
  })
}
