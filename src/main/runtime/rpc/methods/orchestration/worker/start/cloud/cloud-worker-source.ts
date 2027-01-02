import type { CloudChatAgent } from '#shared/agent-launch/cloud/cloud-chat-agent'
import type { AgentLaunchModeReceipt } from '#shared/agent-launch/contracts/agent-launch-intent'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { parseGitHubRemoteIdentity } from '../../../../../../../github/repositories/github-remote-identity-parsing'
import { gitExecFileAsync } from '../../../../../../../git/command-runner/git-exec-file'
import type { RuntimeCommands } from '../../../../../../construction/runtime-commands-contract'
import type { CloudWorker } from '../../../../../../orchestration/workers/cloud/cloud-worker'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { refuseCloudWorker, requireCloudWorkerVendor } from './cloud-worker-start'

type CloudWorkerRuntime = {
  parts: { commands: Pick<RuntimeCommands, 'resolveRuntimeFileTarget'> }
}

type CloudWorkerSource = Pick<CloudWorker, 'repo' | 'branch' | 'commit'> & {
  /** What the workspace has that the cloud will not see. */
  warning?: string
}

/** The commit a cloud worker starts from, once it is known to be on GitHub: the cloud clones it from
 *  there. Orca never commits or pushes to make a task fit. */
async function resolveCloudWorkerSource(
  runtime: CloudWorkerRuntime,
  worktreeId: string
): Promise<CloudWorkerSource> {
  const target = await runtime.parts.commands.resolveRuntimeFileTarget(`id:${worktreeId}`)
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return refuseCloudWorker(
      'cloud_worker_unsupported',
      "This workspace is on another computer, so Orca can't start a cloud worker from it. Run the task here without --cloud."
    )
  }
  const git = async (...args: string[]): Promise<string | null> =>
    gitExecFileAsync(args, { cwd: target.worktree.path }).then(
      ({ stdout }) => stdout.trim(),
      () => null
    )
  const [remote, commit, checkedOut] = await Promise.all([
    git('remote', 'get-url', 'origin'),
    git('rev-parse', '--verify', 'HEAD^{commit}'),
    git('symbolic-ref', '--quiet', '--short', 'HEAD')
  ])
  const github = remote ? parseGitHubRemoteIdentity(remote) : null
  if (!commit || github?.host !== 'github.com') {
    return refuseCloudWorker(
      'cloud_worker_no_repository',
      "This workspace isn't a Git repository with an `origin` on github.com, which is where the cloud gets the code. Run the task here without --cloud."
    )
  }
  const [containing, changes] = await Promise.all([
    git(
      'for-each-ref',
      `--contains=${commit}`,
      '--format=%(refname:lstrip=3)',
      'refs/remotes/origin'
    ),
    git('status', '--porcelain')
  ])
  const pushed = (containing ?? '').split('\n').filter((name) => name && name !== 'HEAD')
  const branch = pushed.find((name) => name === checkedOut) ?? pushed[0]
  if (!branch) {
    return refuseCloudWorker(
      'cloud_worker_commit_not_pushed',
      `Commit ${commit.slice(0, 12)} isn't on GitHub, so the cloud can't get it. Don't commit or push for the person: run the task here without --cloud and tell them why.`
    )
  }
  return {
    repo: `${github.owner}/${github.repo}`,
    branch,
    commit,
    ...(changes === ''
      ? {}
      : {
          warning: `This workspace has uncommitted changes. The cloud worker starts from commit ${commit.slice(0, 12)} and won't see them.`
        })
  }
}

/** Everything a `--cloud` start needs before its Dispatch exists; undefined for any other start. */
export async function prepareCloudWorker(
  runtime: CloudWorkerRuntime,
  start: {
    agent: CloudChatAgent | null | undefined
    why: string | undefined
    mode: AgentLaunchModeReceipt
    worktreeId: string | undefined
    caller: OrchestrationEntryCaller | undefined
  }
): Promise<{ worker: CloudWorker; warning?: string } | undefined> {
  if (!start.agent || !start.why) {
    return undefined
  }
  const startedBy = sessionCallerOf(start.caller)?.orcaSessionId
  if (!startedBy) {
    return refuseCloudWorker(
      'cloud_worker_needs_chat',
      '--cloud works only from an agent in an Orca chat on this computer. Run the task here without --cloud.'
    )
  }
  if (start.mode.mode !== 'structured' || !start.worktreeId) {
    return refuseCloudWorker(
      'cloud_worker_unsupported',
      `This workspace can't start a cloud worker: ${start.mode.detail} Run the task here without --cloud.`
    )
  }
  await requireCloudWorkerVendor(start.agent, start.caller)
  const { warning, ...source } = await resolveCloudWorkerSource(runtime, start.worktreeId)
  return { worker: { agent: start.agent, startedBy, why: start.why, ...source }, warning }
}
