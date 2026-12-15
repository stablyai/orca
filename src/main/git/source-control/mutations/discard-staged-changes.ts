import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../../command-runner/git-runtime-options'
import { bulkPathspecCommands, gitReportedPath } from '../git-pathspec'
import { assertPathsWithinWorktree, bulkDiscardChanges } from './discard-changes'
import { bulkUnstageFiles } from './staging'
import { StatusPorcelainParser } from '../../../../shared/git/status/git-status-porcelain-parser'
import { unmergedRecordPath } from '../../../../shared/git/status/git-status-conflict-entries'
import type { DiscardStagedResult } from '../../../../shared/source-control/listing/source-control-discard-all-sequence'

// Full stat checks for the selected paths: WSL drive checkouts inject core.checkStat=minimal,
// which can miss a same-size edit, and a missed edit here would be overwritten.
// Porcelain v2 without -z prints paths relative to cwd, matching workspace-relative selections in
// subdirectory workspaces (unless status.relativePaths=false, so force it); v1 and -z print repository-root paths.
const STATUS_ARGS = [
  '-c',
  'core.checkStat=default',
  '-c',
  'core.trustctime=true',
  '-c',
  'core.quotePath=false',
  '-c',
  'status.relativePaths=true',
  'status',
  '--porcelain=v2',
  '--no-renames',
  '--untracked-files=all',
  // An ignored file at a staged deletion is still worktree content that a discard would overwrite.
  // Traditional with --untracked-files=all lists each file; matching collapses ignored directories.
  '--ignored=traditional',
  '--'
] as const

/** Git-reported paths in any status record, and those with a worktree change in any record. */
async function readWorktreeChangedPaths(
  worktreePath: string,
  filePaths: readonly string[],
  options: GitRuntimeOptions
): Promise<{ changed: Set<string>; reported: Set<string> }> {
  const changed = new Set<string>()
  const reported = new Set<string>()
  for (const args of bulkPathspecCommands(STATUS_ARGS, filePaths, worktreePath, options)) {
    const { stdout } = await gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
    const parser = new StatusPorcelainParser()
    parser.update(stdout, 0)
    parser.finish()
    for (const entry of parser.entries) {
      reported.add(entry.path)
      if (entry.area !== 'staged') {
        changed.add(entry.path)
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
  return { changed, reported }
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
  const { changed, reported } = await readWorktreeChangedPaths(worktreePath, selectedPaths, options)
  const reportedPath = (filePath: string): string =>
    gitReportedPath(filePath, worktreePath, options)
  const discardPaths = selectedPaths.filter((filePath) => {
    const gitPath = reportedPath(filePath)
    return reported.has(gitPath) && !changed.has(gitPath)
  })
  const keptWorktreePaths = selectedPaths.filter((filePath) => changed.has(reportedPath(filePath)))
  await bulkUnstageFiles(worktreePath, selectedPaths, options)
  await bulkDiscardChanges(worktreePath, discardPaths, options)
  return { keptWorktreePaths }
}
