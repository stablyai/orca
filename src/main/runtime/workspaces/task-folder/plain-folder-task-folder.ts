import { preflightMemberOverrides } from './member-base-refs'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import { materializeTaskCompanions } from './materialize-task-companions'
import { rollbackTaskFolderItems, type TaskFolderRollbackItem } from './task-folder-rollback'
import type {
  ProjectMultiMemberWorktreePlan,
  ResolvedWorktreeMember
} from './project-worktree-companion-members'
import { memberPathKey } from './member-folder-names'
import { linkLooseFiles, rollbackLooseFiles, type LooseFileRollback } from './link-loose-files'
import { assertRealTaskFolderRoot, verifyTaskFolderRootIdentity } from './task-folder-symlink'

function pathsOverlap(left: string, right: string): boolean {
  const a = memberPathKey(left)
  const b = memberPathKey(right)
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)
}

export function resolvePlainFolderMemberRelativePath(
  anchorPath: string,
  member: ResolvedWorktreeMember,
  usedPaths: Set<string>
): string {
  const rel = path.relative(path.resolve(anchorPath), path.resolve(member.sourcePath))
  const isNestedInsideAnchor = Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
  let preferred = isNestedInsideAnchor
    ? rel.split(path.sep).filter(Boolean).join('/')
    : member.segment
  if (!preferred || preferred === '.' || preferred === '..') {
    preferred = member.segment
  }
  const overlapsAny = (candidate: string): boolean =>
    [...usedPaths].some((existing) => pathsOverlap(existing, candidate))
  // If a nested path overlaps an ancestor/descendant already claimed, fall back to a flat sibling segment.
  const base = overlapsAny(preferred) ? member.segment : preferred
  let candidate = base
  let suffix = 2
  while (overlapsAny(candidate) && suffix < 10_000) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }
  if (overlapsAny(candidate)) {
    candidate = `member-${usedPaths.size + 1}-${crypto.randomUUID().slice(0, 8)}`
  }
  usedPaths.add(candidate)
  return candidate
}

/**
 * Materializes a plain-folder-rooted multi-repo TaskFolder:
 * - Creates aligned Git worktrees for each Git member (preserving relative paths under the plain anchor)
 * - Symlinks/junctions explicit folder companions
 * - Links loose files alongside the selected checkouts
 */
export async function materializePlainFolderTaskFolder(args: {
  plan: ProjectMultiMemberWorktreePlan
  taskRootPath: string
  branchName: string
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  refreshRemoteBase?: boolean
}): Promise<{
  taskFolderId: string
  staleBaseWarning?: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
  linkedRootEntries: string[]
}> {
  const { plan, taskRootPath, branchName, baseBranch, memberBaseBranches } = args
  const taskFolderId = crypto.randomUUID()
  const rollbacks: TaskFolderRollbackItem[] = []
  const usedRelativePaths = new Set<string>()
  const looseEntries: LooseFileRollback[] = []
  await fs.mkdir(taskRootPath, { recursive: true })
  const root = await assertRealTaskFolderRoot(taskRootPath)
  if (!root) {
    throw new Error('Task folder disappeared during creation')
  }

  try {
    await preflightMemberOverrides(plan, memberBaseBranches)
    const { members, extraRoots, warnings } = await materializeTaskCompanions({
      companions: plan.companions,
      relativePath: (companion) =>
        resolvePlainFolderMemberRelativePath(plan.anchor.sourcePath, companion, usedRelativePaths),
      taskRootPath,
      branchName,
      baseBranch,
      memberBaseBranches,
      refreshRemoteBase: args.refreshRemoteBase,
      rollbacks
    })

    const linkedRootEntries = await linkLooseFiles(
      plan.anchor.sourcePath,
      taskRootPath,
      usedRelativePaths,
      looseEntries
    )

    const now = Date.now()
    const record: TaskFolderRecord = {
      id: taskFolderId,
      projectId: plan.projectId,
      taskRootPath,
      branchName,
      members,
      extraRoots,
      ...(linkedRootEntries.length > 0 ? { linkedRootEntries } : {}),
      createdAt: now,
      updatedAt: now
    }
    await fs.writeFile(
      path.join(taskRootPath, '.orca-task-folder.json'),
      `${JSON.stringify(record, null, 2)}\n`,
      { encoding: 'utf8', flag: 'wx' }
    )

    return {
      ...(warnings.length ? { staleBaseWarning: warnings.join(' ') } : {}),
      taskFolderId,
      taskFolderRoot: taskRootPath,
      members,
      linkedRootEntries
    }
  } catch (error) {
    if (await verifyTaskFolderRootIdentity(root).catch(() => false)) {
      await rollbackLooseFiles(root, looseEntries)
      await rollbackTaskFolderItems(rollbacks, taskRootPath)
      if (await verifyTaskFolderRootIdentity(root).catch(() => false)) {
        await fs.rmdir(taskRootPath).catch(() => undefined)
      }
    }
    throw error
  }
}
