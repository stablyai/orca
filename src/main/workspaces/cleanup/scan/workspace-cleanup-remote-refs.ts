import { createHash } from 'node:crypto'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupRemoteRefs = { hash: string; oidsByBranch: Map<string, string[]> }

/** One listing per repo and pass: every remote ref's tip, hashed, and grouped by branch name. */
export async function readWorkspaceCleanupRemoteRefs(
  repoPath: string,
  signal: AbortSignal | undefined
): Promise<WorkspaceCleanupRemoteRefs | null> {
  try {
    const { stdout } = await withWorkspaceCleanupTimeout(
      (signal) =>
        gitExecFileAsync(['for-each-ref', '--format=%(objectname) %(refname)', 'refs/remotes'], {
          cwd: repoPath,
          env: offlineGitEnv(),
          signal
        }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out listing remote refs.',
      signal
    )
    const oidsByBranch = new Map<string, string[]>()
    for (const line of stdout.split('\n')) {
      // A slash in a remote name hides its refs here, which can only delay a cleanup.
      const match = /^(\S+) refs\/remotes\/[^/]+\/(.+)$/.exec(line)
      if (match) {
        const oids = oidsByBranch.get(match[2]) ?? []
        oids.push(match[1])
        oidsByBranch.set(match[2], oids)
      }
    }
    return { hash: createHash('sha1').update(stdout).digest('hex'), oidsByBranch }
  } catch {
    return null
  }
}
