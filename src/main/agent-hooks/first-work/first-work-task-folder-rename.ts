import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getGitCurrentBranchName } from '../../../shared/git/refs/git-current-branch'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { withCheckoutLock } from '../../git/worktrees/checkout/branch-switch'
import { resolveUniqueBranchName, type GitExec } from '../../git/worktrees/checkout/branch-rename'
import { replaceLocalFileBytesIfUnchanged } from '../../filesystem/local-file-io/local-disk-bytes-replace'
import { readRealManifestFile } from '../../runtime/workspaces/task-folder/task-folder-symlink'
import type {
  FirstWorkBranchRenameDeps,
  FirstWorkTaskFolder
} from './first-work-branch-rename-deps'
import type { FirstWorkAttempt, FirstWorkRenameVerdict } from './first-work-rename-attempts'
import {
  recheckBeforeRename,
  renameGuardsPass,
  syncRenameGuards
} from './first-work-rename-recheck'
import { verdictBuilders } from './first-work-rename-verdicts'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

async function taskFolderManifest(folder: FirstWorkTaskFolder, oldBranch: string) {
  const filePath = path.join(folder.root, '.orca-task-folder.json')
  const raw = await readRealManifestFile(filePath)
  const parsed: unknown = raw === null ? null : JSON.parse(raw)
  if (
    !record(parsed) ||
    parsed.id !== folder.id ||
    parsed.branchName !== oldBranch ||
    !Array.isArray(parsed.members)
  ) {
    throw new Error('Task folder changed before branch rename')
  }
  const members = parsed.members
  if (
    members.length !== folder.members.length ||
    !folder.members.every((member) =>
      members.some(
        (entry) =>
          record(entry) &&
          entry.memberId === member.memberId &&
          entry.checkoutPath === member.checkoutPath &&
          entry.branch === member.branch
      )
    )
  ) {
    throw new Error('Task folder members changed before branch rename')
  }
  return {
    raw: raw!,
    content: (branch: string) =>
      JSON.stringify(
        {
          ...parsed,
          branchName: branch,
          updatedAt: Date.now(),
          members: members.map((member) =>
            record(member) && member.kind === 'git' ? { ...member, branch } : member
          )
        },
        null,
        2
      ),
    replace: async (before: string, after: string) => {
      const result = await replaceLocalFileBytesIfUnchanged(
        filePath,
        (temporary) => writeFile(temporary, after, 'utf8'),
        { expectedSha256: createHash('sha256').update(before).digest('hex') }
      )
      if (!result.ok) {
        throw new Error('Task folder manifest changed during branch rename')
      }
    }
  }
}

/** Acquire all member locks in one stable order, including paths with Windows aliases. */
function withCheckoutLocks<T>(paths: readonly string[], run: () => Promise<T>): Promise<T> {
  const unique = new Map(paths.map((cwd) => [normalizeRuntimePathForComparison(cwd), cwd]))
  const ordered = [...unique]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, cwd]) => cwd)
  const acquire = (index: number): Promise<T> =>
    index === ordered.length ? run() : withCheckoutLock(ordered[index], () => acquire(index + 1))
  return acquire(0)
}

/** One task keeps one branch name. Refuse reused/published companions before mutating any member. */
export async function renameFirstWorkBranches(args: {
  worktreeId: string
  worktreePath: string
  currentBranch: string
  slug: string
  compute: (leaf: string) => string
  deps: FirstWorkBranchRenameDeps
  attempt: FirstWorkAttempt
}): Promise<FirstWorkRenameVerdict | string> {
  const { worktreeId, worktreePath, currentBranch, deps, attempt } = args
  const { stop, defer } = verdictBuilders(worktreeId, deps)
  const folder = deps.getTaskFolderRenameState?.(worktreeId)
  const snapshot = JSON.stringify(folder)
  const folderIsCurrent = () =>
    JSON.stringify(deps.getTaskFolderRenameState?.(worktreeId)) === snapshot
  const anchorKey = normalizeRuntimePathForComparison(worktreePath)
  const members = folder?.members.filter((member) => member.kind === 'git')
  if (
    folder &&
    (!deps.setTaskFolderRenameMembers ||
      !members?.some(
        (member) => normalizeRuntimePathForComparison(member.checkoutPath) === anchorKey
      ))
  ) {
    return defer('interrupted', 'task folder anchor is unavailable')
  }
  if (
    members?.some(
      (member) =>
        member.branch !== currentBranch ||
        (normalizeRuntimePathForComparison(member.checkoutPath) !== anchorKey &&
          member.branchCreatedByOrca !== true)
    )
  ) {
    return stop('name-chosen', 'a task folder member has a chosen or pre-existing branch', true)
  }
  const paths = members?.map((member) => member.checkoutPath) ?? [worktreePath]
  return withCheckoutLocks(paths, async () => {
    if (!folderIsCurrent()) {
      return defer('interrupted', 'task folder membership changed during generation')
    }
    const runs: GitExec[] = paths.map((cwd) => (gitArgs) => gitExecFileAsync(gitArgs, { cwd }))
    const newBranch = await resolveUniqueBranchName(
      runs[0],
      args.slug,
      args.compute,
      currentBranch,
      100,
      runs.slice(1)
    )
    if (!newBranch || newBranch === currentBranch) {
      return stop(
        'no-distinct-name',
        `no distinct unique branch name for slug "${args.slug}"`,
        true
      )
    }
    for (const run of runs) {
      const blocked = await recheckBeforeRename(worktreeId, currentBranch, run, deps, attempt)
      if (blocked) {
        return blocked
      }
    }
    const manifest = folder ? await taskFolderManifest(folder, currentBranch) : null
    const updatedManifest = manifest?.content(newBranch)
    const attempted: number[] = []
    let manifestWritten = false
    try {
      for (const [index, cwd] of paths.entries()) {
        attempted.push(index)
        await gitExecFileAsync(['branch', '-m', currentBranch, newBranch], {
          cwd,
          canStart: () => folderIsCurrent() && renameGuardsPass(worktreeId, deps, attempt)
        })
      }
      attempt.assertIncarnation()
      if (!folderIsCurrent()) {
        throw new Error('Task folder membership changed during branch rename')
      }
      if (folder && manifest && updatedManifest) {
        await manifest.replace(manifest.raw, updatedManifest)
        manifestWritten = true
        deps.setTaskFolderRenameMembers!(
          worktreeId,
          folder.members.map((member) =>
            member.kind === 'git' ? { ...member, branch: newBranch } : member
          )
        )
      }
      return newBranch
    } catch (error) {
      // A replaced workspace belongs to its new incarnation; never roll back through its paths.
      if (attempt.isIncarnationCurrent()) {
        const rollbackErrors: unknown[] = []
        for (const index of attempted.toReversed()) {
          try {
            // Git can move the ref before a later config write fails. Read back instead of assuming exit status.
            if ((await getGitCurrentBranchName(runs[index])) === newBranch) {
              await gitExecFileAsync(['branch', '-m', newBranch, currentBranch], {
                cwd: paths[index]
              })
            }
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError)
          }
        }
        if (manifestWritten && manifest && updatedManifest) {
          await manifest
            .replace(updatedManifest, manifest.raw)
            .catch((rollbackError) => rollbackErrors.push(rollbackError))
        }
        if (rollbackErrors.length > 0) {
          throw new AggregateError(
            [error, ...rollbackErrors],
            'Task folder branch rename could not be rolled back completely'
          )
        }
      }
      const refused = syncRenameGuards(worktreeId, deps, attempt)
      if (refused) {
        return refused
      }
      throw error
    }
  })
}
