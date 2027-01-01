import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { lstatBigInt } from '../../../filesystem/asar-transparent-fs'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  gitReadOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'
import { assertPathsWithinWorktree, bulkDiscardChanges } from './discard-changes'
import { bulkUnstageFiles } from './staging'
import {
  captureDiscardWorktreeSnapshot,
  ignoreAbsence,
  parentGitPaths,
  worktreeHostPaths
} from './tracked-restore-guard'
import { iterateNulDelimitedFields } from '#shared/git/commands/nul-delimited-fields'
import { StatusPorcelainParser } from '#shared/git/status/git-status-porcelain-parser'
import { unmergedRecordPath } from '#shared/git/status/git-status-conflict-entries'
import type { DiscardStagedResult } from '#shared/source-control/listing/source-control-discard-all-sequence'

// Full stat checks for the selected paths: WSL drive checkouts inject core.checkStat=minimal,
// which can miss a same-size edit, and a missed edit here would be overwritten.
// Porcelain v2 without -z prints paths relative to cwd, matching workspace-relative selections in
// subdirectory workspaces; v1 and -z print repository-root paths.
const STATUS_ARGS = [
  '-c',
  'core.checkStat=default',
  '-c',
  'core.trustctime=true',
  '-c',
  'core.quotePath=false',
  'status',
  '--porcelain=v2',
  '--no-renames',
  '--untracked-files=all',
  // An ignored file at a staged deletion is still worktree content that a discard would overwrite.
  // Traditional with --untracked-files=all lists each file; matching collapses ignored directories.
  '--ignored=traditional',
  '--'
] as const

type WorktreeChangedPaths = {
  /** Paths to unstage without touching the working copy. */
  changed: Set<string>
  /** Paths in any status record. */
  reported: Set<string>
  stagedDeletes: Set<string>
}

async function readWorktreeChangedPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
) {
  const changed = new Set<string>()
  const reported = new Set<string>()
  const stagedDeletes = new Set<string>()
  const addedGitlinks = new Set<string>()
  // Status can hide edits behind skip-worktree (S) or assume-unchanged (lowercase). Reset can clear both.
  const listFlags = ['ls-files', '-v', '-z', '--']
  for (const args of bulkPathspecCommands(listFlags, filePaths, worktreePath, options)) {
    const { stdout } = await gitExecFileAsync(
      args,
      gitReadOptionsForWorktree(worktreePath, options)
    )
    for (const entry of iterateNulDelimitedFields(stdout)) {
      if (/^[Sa-z] /.test(entry)) {
        changed.add(entry.slice(2))
      }
    }
  }
  const findChangedPaths = await captureDiscardWorktreeSnapshot(worktreePath, filePaths, options)
  for (const args of bulkPathspecCommands(STATUS_ARGS, filePaths, worktreePath, options)) {
    const { stdout } = await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    const parser = new StatusPorcelainParser()
    parser.update(stdout, 0)
    parser.finish()
    for (const entry of parser.entries) {
      reported.add(entry.path)
      if (entry.area !== 'staged') {
        changed.add(entry.path)
      } else if (entry.indexMode === '160000') {
        // Clean can delete a new checkout. Recursive restore can overwrite edits hidden from parent status.
        changed.add(entry.path)
        if (entry.status === 'added') {
          addedGitlinks.add(entry.path)
        }
      } else if (entry.status === 'deleted') {
        stagedDeletes.add(entry.path)
      }
    }
    for (const line of parser.unmergedLines) {
      const unmergedPath = unmergedRecordPath(line)
      reported.add(unmergedPath)
      changed.add(unmergedPath)
    }
    for (const ignoredPath of parser.ignoredPaths) {
      reported.add(ignoredPath)
      changed.add(ignoredPath)
    }
  }
  for (const deleted of stagedDeletes) {
    // After git rm --cached, a checkout left at the deleted path appears as ? path/ or ! path/.
    // A gitlink replacing tracked files also has deletions that would restore into the checkout.
    if (
      changed.has(`${deleted}/`) ||
      (addedGitlinks.size > 0 &&
        parentGitPaths(deleted).some((parent) => addedGitlinks.has(parent)))
    ) {
      changed.add(deleted)
    }
  }
  return { changed, reported, stagedDeletes, findChangedPaths }
}

type OccupiedDelete = 'reported-edit' | 'unreported-file'

/** Staged deletions whose path still opens a file, which a case-insensitive disk lists under another spelling. */
async function findOccupiedStagedDeletes(
  worktreePath: string,
  { changed, reported, stagedDeletes }: WorktreeChangedPaths,
  options: GitRuntimeOptions
): Promise<Map<string, OccupiedDelete>> {
  const foldPath = (gitPath: string): string => gitPath.normalize('NFC').toUpperCase()
  const presentPaths = [...reported].filter((gitPath) => !stagedDeletes.has(gitPath))
  const presentBySpelling = Map.groupBy(presentPaths, foldPath)
  const { toHostPath } = worktreeHostPaths(worktreePath, options)
  const statPath = (gitPath: string) => lstatBigInt(toHostPath(gitPath)).catch(ignoreAbsence)
  // A path under a symlinked folder opens a file elsewhere, not a case alias of this one.
  const isInRealFolders = async (gitPath: string): Promise<boolean> => {
    for (const parent of parentGitPaths(gitPath)) {
      if (!(await statPath(parent))?.isDirectory()) {
        return false
      }
    }
    return true
  }

  const occupied = new Map<string, OccupiedDelete>()
  await forEachWithConcurrency([...stagedDeletes], 16, async (gitPath) => {
    const target = changed.has(gitPath) ? undefined : await statPath(gitPath)
    if (!target || target.isDirectory() || !(await isInRealFolders(gitPath))) {
      return
    }
    for (const candidate of presentBySpelling.get(foldPath(gitPath)) ?? []) {
      const present = await statPath(candidate)
      if (present && present.dev === target.dev && present.ino === target.ino) {
        // Restoring over the renamed file loses only its unstaged edits.
        if (changed.has(candidate)) {
          occupied.set(gitPath, 'reported-edit')
        }
        return
      }
    }
    occupied.set(gitPath, 'unreported-file')
  })
  return occupied
}

/** Discard staged-only paths like Discard; paths with unstaged changes are only unstaged so those edits survive. */
export async function discardStagedChanges(
  worktreePath: string,
  filePaths: string[],
  options: GitRuntimeOptions = {}
): Promise<DiscardStagedResult> {
  assertPathsWithinWorktree(worktreePath, filePaths)
  const selectedPaths = [...new Set(filePaths)]
  if (selectedPaths.length === 0) {
    return { keptWorktreePaths: [] }
  }
  const status = await readWorktreeChangedPaths(worktreePath, selectedPaths, options)
  const { changed, reported, findChangedPaths } = status
  const occupied = await findOccupiedStagedDeletes(worktreePath, status, options)
  const reportedPath = (filePath: string): string =>
    gitReportedPath(filePath, worktreePath, options)
  const discardPaths = selectedPaths.filter((filePath) => {
    const gitPath = reportedPath(filePath)
    return reported.has(gitPath) && !changed.has(gitPath) && !occupied.has(gitPath)
  })
  const keptWorktreePaths = selectedPaths.filter((filePath) => {
    const gitPath = reportedPath(filePath)
    return changed.has(gitPath) || occupied.get(gitPath) === 'unreported-file'
  })
  await bulkUnstageFiles(worktreePath, selectedPaths, options)
  const savedDuringUnstage = new Set(await findChangedPaths(discardPaths))
  const { refused } = await bulkDiscardChanges(
    worktreePath,
    discardPaths.filter((filePath) => !savedDuringUnstage.has(filePath)),
    { ...options, findChangedPaths }
  )
  return {
    keptWorktreePaths: [
      ...keptWorktreePaths,
      ...savedDuringUnstage,
      ...refused.map(({ path }) => path)
    ]
  }
}
