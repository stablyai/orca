import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import type { gitOptionsForWorktree } from '../../command-runner/git-runtime-options'

// `%P` hides a parent that a shallow clone cut off, but the raw commit header still names it.
export async function isShallowCloneBoundary(
  parentlessCommitId: string,
  execution: ReturnType<typeof gitOptionsForWorktree>
): Promise<boolean> {
  const { stdout: rawCommit } = await gitExecFileAsync(
    ['cat-file', '-p', parentlessCommitId],
    execution
  )
  const header = rawCommit.split(/\r?\n\r?\n/, 1)[0] ?? ''
  return /^parent /m.test(header)
}
