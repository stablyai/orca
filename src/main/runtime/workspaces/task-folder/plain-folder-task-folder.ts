import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import { copyCompanionIncludedFiles } from './task-folder-include-copy'
import {
  assertSafeGitArg,
  resolveTaskFolderMemberBaseRef,
  runTaskFolderGit,
  taskFolderBranchExists
} from './task-folder-git'
import type {
  ProjectMultiMemberWorktreePlan,
  ResolvedWorktreeMember
} from './project-worktree-companion-members'
import { removeSymlinkOrJunction } from './task-folder-symlink'
import { prepareTaskFolderMemberBaseRefresh } from './task-folder-member-base-refresh'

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
  | { kind: 'symlink'; targetPath: string }

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.lstat(targetPath)
    return true
  } catch {
    return false
  }
}

async function rollbackMaterialized(
  items: readonly MaterializedRollbackItem[],
  taskRootPath: string
): Promise<void> {
  for (const item of items.toReversed()) {
    try {
      if (item.kind === 'symlink') {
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
 * - Symlinks/junctions loose top-level files & non-Git directories from the plain anchor folder
 */
export async function materializePlainFolderTaskFolder(args: {
  plan: ProjectMultiMemberWorktreePlan
  taskRootPath: string
  branchName: string
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  refreshLocalBaseRefOnWorktreeCreate?: boolean
}): Promise<{
  taskFolderId: string
  taskFolderRoot: string
  members: TaskFolderMemberCheckout[]
  linkedRootEntries: string[]
}> {
  const { plan, taskRootPath, branchName, baseBranch, memberBaseBranches } = args
  const taskFolderId = crypto.randomUUID()
  const members: TaskFolderMemberCheckout[] = []
  const extraRoots: string[] = []
  const linkedRootEntries: string[] = []
  const rollbacks: MaterializedRollbackItem[] = []
  const safeBranchName = assertSafeGitArg(branchName, 'branch')
  const updateMemberBases: (() => Promise<void>)[] = []
  const usedRelativePaths = new Set<string>()
  const occupiedTopLevel = new Set<string>(['.git', '.orca-task-folder.json'])
  const relTaskFromAnchor = path.relative(
    path.resolve(plan.anchor.sourcePath),
    path.resolve(taskRootPath)
  )
  if (
    relTaskFromAnchor &&
    !relTaskFromAnchor.startsWith('..') &&
    !path.isAbsolute(relTaskFromAnchor)
  ) {
    const firstSeg = relTaskFromAnchor.split(path.sep)[0]
    if (firstSeg) {
      occupiedTopLevel.add(firstSeg.toLowerCase())
    }
  }

  await fs.mkdir(taskRootPath, { recursive: true })

  try {
    for (const companion of plan.companions) {
      const relativePath = resolvePlainFolderMemberRelativePath(
        plan.anchor.sourcePath,
        companion,
        usedRelativePaths
      )
      const topSegment = relativePath.split('/')[0]
      if (topSegment) {
        occupiedTopLevel.add(topSegment.toLowerCase())
      }
      const checkoutPath = path.join(taskRootPath, ...relativePath.split('/'))
      await fs.mkdir(path.dirname(checkoutPath), { recursive: true })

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

      const existingBranch = await taskFolderBranchExists(companion.sourcePath, safeBranchName)
      const resolvedBase = existingBranch
        ? undefined
        : await resolveTaskFolderMemberBaseRef({
            repoPath: companion.sourcePath,
            memberDisplayName: companion.displayName,
            memberOverrideBase: memberBaseBranches?.[companion.memberId],
            requestedBaseBranch: baseBranch,
            memberDefaultBase: companion.defaultBaseBranch,
            memberDefaultRemote: companion.defaultRemote
          })
      const refresh =
        args.refreshLocalBaseRefOnWorktreeCreate && !existingBranch
          ? await prepareTaskFolderMemberBaseRefresh({
              repoPath: companion.sourcePath,
              taskBranch: safeBranchName,
              resolvedBase,
              hasRequestedBase: Boolean(
                memberBaseBranches?.[companion.memberId] ||
                baseBranch ||
                companion.defaultBaseBranch
              ),
              defaultRemote: companion.defaultRemote
            })
          : undefined
      const checkoutBase = refresh?.checkoutBase ?? resolvedBase
      const addArgs = existingBranch
        ? ['worktree', 'add', '--end-of-options', checkoutPath, safeBranchName]
        : checkoutBase
          ? [
              'worktree',
              'add',
              // An inferred tracking ref replaced HEAD only as the start commit, not as an upstream.
              ...(refresh && !resolvedBase ? ['--no-track'] : []),
              '-b',
              safeBranchName,
              '--end-of-options',
              checkoutPath,
              checkoutBase
            ]
          : ['worktree', 'add', '-b', safeBranchName, '--end-of-options', checkoutPath]
      await runTaskFolderGit(companion.sourcePath, addArgs)
      rollbacks.push({
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        ...(!existingBranch ? { createdBranch: safeBranchName } : {})
      })

      if (refresh) {
        updateMemberBases.push(refresh.updateLocalBase)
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
        relativePath,
        ...(companion.repoId ? { repoId: companion.repoId } : {}),
        branch: branchName,
        ...(gitdirPath ? { gitdirPath } : {}),
        ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
        branchCreatedByOrca: !existingBranch
      })
    }

    // Link loose non-Git top-level entries from the plain parent folder into the TaskFolder root.
    const anchorEntries = await fs
      .readdir(plan.anchor.sourcePath, { withFileTypes: true })
      .catch(() => [])
    for (const entry of anchorEntries) {
      if (occupiedTopLevel.has(entry.name.toLowerCase())) {
        continue
      }
      const sourceEntryPath = path.join(plan.anchor.sourcePath, entry.name)
      const targetEntryPath = path.join(taskRootPath, entry.name)
      if (await pathExists(targetEntryPath)) {
        continue
      }
      try {
        const isDir =
          entry.isDirectory() ||
          (entry.isSymbolicLink() &&
            Boolean(
              await fs
                .stat(sourceEntryPath)
                .then((s) => s.isDirectory())
                .catch(() => false)
            ))
        const symlinkType =
          process.platform === 'win32' ? (isDir ? 'junction' : 'file') : isDir ? 'dir' : 'file'
        await fs.symlink(sourceEntryPath, targetEntryPath, symlinkType)
        rollbacks.push({ kind: 'symlink', targetPath: targetEntryPath })
        linkedRootEntries.push(entry.name)
      } catch {
        // Non-fatal: skip entries that cannot be linked.
      }
    }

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
      'utf8'
    )

    for (const update of updateMemberBases) {
      await update()
    }
    return { taskFolderId, taskFolderRoot: taskRootPath, members, linkedRootEntries }
  } catch (error) {
    await rollbackMaterialized(rollbacks, taskRootPath)
    throw error
  }
}
