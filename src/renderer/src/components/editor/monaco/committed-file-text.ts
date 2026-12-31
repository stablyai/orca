import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { getRuntimeGitDiff } from '@/runtime/source-control/git/runtime-git-diff-client'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { GIT_DIFF_SUBMODULE_HEAD_CAPABILITY } from '#shared/source-control/runtime/git-graph-capabilities'

/** The file's text at the HEAD a remote link points to, or null when it cannot be read as text. */
export async function readCommittedText(
  git: RuntimeGitContext,
  filePath: string
): Promise<string | null> {
  const { target } = git
  try {
    if (
      target.kind !== 'local' &&
      git.worktreeId &&
      !(await runtimeEnvironmentSupportsCapability(
        target.environmentId,
        GIT_DIFF_SUBMODULE_HEAD_CAPABILITY
      ))
    ) {
      return null
    }
    const diff = await getRuntimeGitDiff(
      git,
      // In a submodule, stagedInSubmodule reads its own HEAD, not the commit its parent records.
      { filePath, staged: false, compareAgainstHead: true, stagedInSubmodule: true },
      { wakeWslDistro: true }
    )
    return diff.kind === 'text' ? diff.originalContent : null
  } catch {
    return null
  }
}
