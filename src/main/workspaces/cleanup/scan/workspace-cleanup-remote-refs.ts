import { createHash } from 'node:crypto'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../../git/command-runner/git-environment/git-process-env'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'

export type WorkspaceCleanupRemoteRefs = {
  hash: string
  oidsByBranch: Map<string, string[]>
  tipRefsByOid: ReadonlyMap<string, readonly string[]>
  refsByBranch: ReadonlyMap<string, readonly string[]>
}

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
          admissionTier: 'background',
          signal
        }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out listing remote refs.',
      signal
    )
    const oidsByBranch = new Map<string, string[]>()
    const tipRefsByOid = new Map<string, string[]>()
    const refsByBranch = new Map<string, string[]>()
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trimEnd()
      const tipMatch = /^([0-9a-f]{40,64}) (refs\/remotes\/.+)$/i.exec(line)
      if (tipMatch) {
        const oid = tipMatch[1]!.toLowerCase()
        const refName = tipMatch[2]!
        const refs = tipRefsByOid.get(oid) ?? []
        refs.push(refName)
        tipRefsByOid.set(oid, refs)
      }
      // A slash in a remote name hides its refs here, which can only delay a cleanup.
      const match = /^(\S+) (refs\/remotes\/[^/]+\/(.+))$/.exec(line)
      if (match) {
        const branchName = match[3]!
        const oids = oidsByBranch.get(branchName) ?? []
        oids.push(match[1]!)
        oidsByBranch.set(branchName, oids)
        const branchRefs = refsByBranch.get(branchName) ?? []
        branchRefs.push(match[2]!)
        refsByBranch.set(branchName, branchRefs)
      }
    }
    return {
      hash: createHash('sha1').update(stdout).digest('hex'),
      oidsByBranch,
      tipRefsByOid,
      refsByBranch
    }
  } catch {
    return null
  }
}
