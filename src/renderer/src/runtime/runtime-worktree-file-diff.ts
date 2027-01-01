import type { GitDiffResult } from '../../../shared/git/diff/git-diff-compare-types'
import { perforceCandidateForFile, perforceTargetForFile } from '@/lib/perforce-workspace-target'
import type { RuntimeGitContext } from './source-control/git/runtime-git-client-context'
import { getRuntimeGitDiff } from './source-control/git/runtime-git-diff-client'
import { runPerforceOperation } from './runtime-perforce-client'

type DiffArgs = Parameters<typeof getRuntimeGitDiff>[1]
type DiffOptions = Parameters<typeof getRuntimeGitDiff>[2]

/** A file's working diff from the version control its workspace uses: Perforce, else Git. */
export function getRuntimeWorktreeFileDiff(
  context: RuntimeGitContext,
  args: DiffArgs,
  options?: DiffOptions
): Promise<GitDiffResult> {
  // Why sync for Git-only workspaces: the editor's diff loader shares one in-flight read per tab and
  // expects the Git read to start in the same tick; only a possible Perforce workspace waits on p4.
  if (!perforceCandidateForFile(context)) {
    return getRuntimeGitDiff(context, args, options)
  }
  return readPossiblyPerforceDiff(context, args, options)
}

async function readPossiblyPerforceDiff(
  context: RuntimeGitContext,
  args: DiffArgs,
  options: DiffOptions
): Promise<GitDiffResult> {
  const perforce = await perforceTargetForFile(context)
  return perforce
    ? runPerforceOperation(perforce, 'diff', { filePath: args.filePath })
    : getRuntimeGitDiff(context, args, options)
}
