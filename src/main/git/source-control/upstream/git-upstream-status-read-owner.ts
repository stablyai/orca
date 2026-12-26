import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitUpstreamDivergedProbeMode } from '../../../../shared/git/remotes/git-upstream-status'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../../../shared/concurrency/in-flight-promise-dedupe'

/** Fix key order for JSON.stringify and make new push-target fields fail the exhaustive type check. */
function pushTargetKeyParts(pushTarget: GitPushTarget): readonly unknown[] {
  const {
    remoteName,
    branchName,
    remoteUrl,
    remoteCreated,
    localBranchName,
    isFormerBranchName,
    ...rest
  } = pushTarget
  const exhaustive: Record<string, never> = rest
  void exhaustive
  return [
    'explicit-target',
    remoteName,
    branchName,
    remoteUrl ?? null,
    remoteCreated ?? null,
    localBranchName ?? null,
    isFormerBranchName ?? null
  ]
}

export type GitUpstreamStatusExecutionIdentity =
  | { kind: 'native' }
  | { kind: 'wsl'; distro: string }
  | { kind: 'ssh-provider' }

export class GitUpstreamStatusReadOwner {
  private readonly inFlightReads = new InFlightPromiseDedupe<GitUpstreamStatus>()

  read(
    executionIdentity: GitUpstreamStatusExecutionIdentity,
    worktreePath: string,
    pushTarget: GitPushTarget | undefined,
    load: () => Promise<GitUpstreamStatus>,
    divergedProbeMode: GitUpstreamDivergedProbeMode = 'exact'
  ): Promise<GitUpstreamStatus> {
    const key = stableInFlightKey([
      executionIdentity,
      worktreePath,
      pushTarget ? pushTargetKeyParts(pushTarget) : ['configured-upstream'],
      divergedProbeMode
    ])
    return this.inFlightReads.run(key, load)
  }

  invalidate(): void {
    this.inFlightReads.clear()
  }
}

export const nativeAndWslGitUpstreamStatusReadOwner = new GitUpstreamStatusReadOwner()
