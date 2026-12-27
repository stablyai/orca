import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  TaskFolderMemberCheckout,
  TaskFolderRecord
} from '../../../../shared/project/task-folder/task-folder-types'
import { englishTranslate } from '../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { copyCompanionIncludedFiles } from './task-folder-include-copy'
import { addTaskFolderGitMember, runTaskFolderGit } from './task-folder-git'
import type {
  ProjectMultiMemberWorktreePlan,
  ResolvedWorktreeMember
} from './project-worktree-companion-members'
import { memberPathKey } from './member-folder-names'
import { linkLooseFiles } from './link-loose-files'
import { removeSymlinkOrJunction } from './task-folder-symlink'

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
  const isNestedInsideAnchor =
    Boolean(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)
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
 * - Links loose files alongside the selected checkouts
 */
export async function materializePlainFolderTaskFolder(args: {
  plan: ProjectMultiMemberWorktreePlan
  taskRootPath: string
  branchName: string
  /** Branch by member ID, for members whose name differs from `branchName`. */
  memberBranchNames?: ReadonlyMap<string, string>
  baseBranch?: string
  memberBaseBranches?: Record<string, string>
  refreshRemoteBase?: boolean
}): Promise<{
  taskFolderId: string
  warning?: string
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
    for (const companion of plan.companions) {
      const relativePath = resolvePlainFolderMemberRelativePath(
        plan.anchor.sourcePath,
        companion,
        usedRelativePaths
      )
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

      const memberBranchName =
        companion.existingBranch?.name ??
        args.memberBranchNames?.get(companion.memberId) ??
        branchName
      const baseRef = await addTaskFolderGitMember({
        reuseBranch: !!companion.existingBranch,
        repoPath: companion.sourcePath,
        memberDisplayName: companion.displayName,
        memberOverrideBase: memberBaseBranches?.[companion.memberId],
        memberDefaultBase: companion.defaultBaseBranch,
        memberDefaultRemote: companion.defaultRemote,
        refreshRemoteBase: args.refreshRemoteBase,
        onWarning: (warning) => warnings.push(warning),
        requestedBaseBranch: baseBranch,
        checkoutPath,
        branchName: memberBranchName
      })
      rollbacks.push({
        kind: 'git',
        sourcePath: companion.sourcePath,
        checkoutPath,
        createdBranch: companion.existingBranch ? undefined : memberBranchName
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
        branch: memberBranchName,
        ...(baseRef ? { baseRef } : {}),
        ...(gitdirPath ? { gitdirPath } : {}),
        ...(gitMarkerInode ? { gitMarkerInode, gitMarkerIdentityOrigin: 'creation' as const } : {}),
        branchCreatedByOrca: !companion.existingBranch
      })
    }

    const { linkedRootEntries, failure } = await linkLooseFiles(
      plan.anchor.sourcePath,
      taskRootPath,
      usedRelativePaths
    )

    if (failure) {
      const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
      warnings.push(
        failure === 'cross-device'
          ? translate(
              'newWorkspace.looseFilesAcrossDrives',
              'Orca couldn’t link some files outside Git across drives. Open them in the project folder or create a workspace on the same drive as the project.'
            )
          : translate(
              'newWorkspace.looseFilesUnavailable',
              'Orca couldn’t link some files outside Git to this workspace. Open them in the project folder.'
            )
      )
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
      { encoding: 'utf8', flag: 'wx' }
    )

    return {
      ...(warnings.length ? { warning: warnings.join(' ') } : {}),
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
