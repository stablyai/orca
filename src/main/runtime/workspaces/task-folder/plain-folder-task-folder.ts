import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import { copyCompanionIncludedFiles } from './task-folder-include-copy'
import { addTaskFolderGitMember, runTaskFolderGit } from './task-folder-git'
import type {
  ProjectMultiMemberWorktreePlan,
  ResolvedWorktreeMember
} from './project-worktree-companion-members'
import { linkLooseFiles } from './link-loose-files'
import { removeSymlinkOrJunction } from './task-folder-symlink'
import { materializeTaskFolderReference } from './task-folder-reference'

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

type MaterializedRollbackItem =
  | { kind: 'git'; sourcePath: string; checkoutPath: string; createdBranch?: string }
  | { kind: 'reference'; checkoutPath: string }
  | { kind: 'symlink'; targetPath: string }

async function rollbackMaterialized(
  items: readonly MaterializedRollbackItem[],
  taskRootPath: string
): Promise<void> {
  for (const item of items.toReversed()) {
    try {
      if (item.kind === 'reference') {
        await fs.rm(item.checkoutPath, { recursive: true, force: true })
      } else if (item.kind === 'symlink') {
        await removeSymlinkOrJunction(item.targetPath)
      } else {
        await runTaskFolderGit(item.sourcePath, [
          'worktree',
          'remove',
          '--force',
          '--',
          item.checkoutPath
        ])
        if (item.createdBranch && !item.createdBranch.startsWith('-')) {
          await runTaskFolderGit(item.sourcePath, ['branch', '-D', '--', item.createdBranch]).catch(
            () => undefined
          )
        }
      }
    } catch {
      // Best-effort rollback for partial failures.
    }
  }
  await fs.rm(taskRootPath, { recursive: true, force: true }).catch(() => undefined)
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
  const warnings: string[] = []
  const taskFolderId = crypto.randomUUID()
  const members: TaskFolderMemberCheckout[] = []
  const extraRoots: string[] = []
  const rollbacks: MaterializedRollbackItem[] = []
  const usedRelativePaths = new Set<string>()
  await fs.mkdir(taskRootPath, { recursive: true })

  try {
    const sourceIsPlainFolder = plan.anchor.kind === 'folder'
    const candidates = sourceIsPlainFolder ? plan.companions : [plan.anchor, ...plan.companions]
    for (const companion of candidates) {
      const relativePath = resolvePlainFolderMemberRelativePath(
        plan.anchor.sourcePath,
        companion,
        usedRelativePaths
      )
      if (companion.mode === 'exclude') {
        continue
      }
      const checkoutPath = path.join(taskRootPath, ...relativePath.split('/'))
      await fs.mkdir(path.dirname(checkoutPath), { recursive: true })

      if (companion.mode === 'reference') {
        members.push(
          await materializeTaskFolderReference(
            companion,
            checkoutPath,
            relativePath,
            memberBaseBranches?.[companion.memberId] ??
              (companion === plan.anchor ? baseBranch : undefined)
          )
        )
        rollbacks.push({ kind: 'reference', checkoutPath })
        continue
      }

      if (companion.kind === 'folder') {
        try {
          const symlinkType = process.platform === 'win32' ? 'junction' : 'dir'
          await fs.symlink(companion.sourcePath, checkoutPath, symlinkType)
          rollbacks.push({ kind: 'symlink', targetPath: checkoutPath })
          members.push({
            memberId: companion.memberId,
            displayName: companion.displayName,
            kind: 'folder',
            sourcePath: companion.sourcePath,
            checkoutPath,
            relativePath
          })
        } catch {
          members.push({
            memberId: companion.memberId,
            displayName: companion.displayName,
            kind: 'folder',
            sourcePath: companion.sourcePath,
            checkoutPath: companion.sourcePath,
            relativePath
          })
        }
        extraRoots.push(companion.sourcePath)
        continue
      }

      await addTaskFolderGitMember({
        repoPath: companion.sourcePath,
        memberDisplayName: companion.displayName,
        memberOverrideBase: memberBaseBranches?.[companion.memberId],
        memberDefaultBase: companion.defaultBaseBranch,
        memberDefaultRemote: companion.defaultRemote,
        refreshRemoteBase: args.refreshRemoteBase,
        onWarning: (warning) => warnings.push(warning),
        requestedBaseBranch: sourceIsPlainFolder ? baseBranch : undefined,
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
        relativePath,
        ...(companion.repoId ? { repoId: companion.repoId } : {}),
        branch: branchName,
        ...(gitdirPath ? { gitdirPath } : {}),
        ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
        branchCreatedByOrca: true
      })
    }

    const linkedRootEntries = sourceIsPlainFolder
      ? await linkLooseFiles(plan.anchor.sourcePath, taskRootPath, usedRelativePaths)
      : []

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
    await rollbackMaterialized(rollbacks, taskRootPath)
    throw error
  }
}
