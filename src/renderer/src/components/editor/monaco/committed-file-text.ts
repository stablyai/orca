import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import { getRuntimeGitDiff } from '@/runtime/source-control/git/runtime-git-diff-client'

/** The file's text at the HEAD a remote link points to, or null when it cannot be read as text. */
export async function readCommittedText(
  git: RuntimeGitContext,
  filePath: string
): Promise<string | null> {
  const wake = { wakeWslDistro: true }
  // Only this read uses a submodule's own HEAD, not the commit its parent records; Git refuses it elsewhere.
  const diff = await getRuntimeGitDiff(
    git,
    { filePath, staged: true, stagedInSubmodule: true },
    wake
  )
    .catch(() =>
      getRuntimeGitDiff(git, { filePath, staged: false, compareAgainstHead: true }, wake)
    )
    .catch(() => null)
  return diff?.kind === 'text' ? diff.originalContent : null
}
