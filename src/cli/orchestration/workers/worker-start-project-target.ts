import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { ORCHESTRATION_WORKER_START_MEMBERS_RUNTIME_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { getOptionalStringFlag, getPresentStringFlag } from '../../arguments/flags'
import { followUpServerFlag } from '../../hosts/remote-server-selection'
import { findProjectSetups, setupHostId } from '../../projects/project-selector'
import type { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import { readRetryRequestFlag } from '../recovery/retry-request-flag'
import {
  readStatusCapabilities,
  selectsProjectMembers
} from '../../workspaces/worktree-create-capabilities'
import { resolveProjectMemberSelection } from '../../workspaces/worktree-project-members'

type WorkerStartRepoTarget = {
  repo?: string
  selectedGitMemberIds?: string[]
  memberBaseBranches?: Record<string, string>
}

/** `--project` names its setup on the Orca that runs the worker; other hosts still take `--repo`. */
export async function resolveWorkerStartRepoTarget(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<WorkerStartRepoTarget> {
  const projectSelector = getPresentStringFlag(flags, 'project')
  // An empty --repo must fail: a dropped selector silently places the worker here.
  const repo = getPresentStringFlag(flags, 'repo')
  if (projectSelector === undefined) {
    const orphan = ['member', 'member-base'].find((name) => flags.has(name))
    if (orphan) {
      throw new RuntimeClientError('invalid_argument', `--${orphan} requires --project.`)
    }
    return { repo }
  }
  if (repo !== undefined) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --repo or --project, not both.')
  }
  if (flags.has('on')) {
    throw new RuntimeClientError(
      'invalid_argument',
      "--project can't be combined with --on. Pass --repo <selector> from that server."
    )
  }
  const worktree = getOptionalStringFlag(flags, 'worktree')
  if (worktree !== 'new-child' && worktree !== 'new-top-level') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--project, --member and --member-base apply only to new-child or new-top-level worktrees.'
    )
  }
  try {
    return await resolveProjectTarget(projectSelector, flags, client)
  } catch (error) {
    throw explainRefusedReplay(error, flags)
  }
}

async function resolveProjectTarget(
  projectSelector: string,
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<WorkerStartRepoTarget> {
  const { setups } = (await client.call<{ setups: ProjectHostSetup[] }>('projectHostSetup.list'))
    .result
  const setup = (await findProjectSetups(client, setups, projectSelector)).find(
    (candidate) =>
      candidate.setupState === 'ready' && setupHostId(candidate) === LOCAL_EXECUTION_HOST_ID
  )
  if (!setup) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project ${projectSelector} has no ready setup on the computer running this Orca. Run \`orca project list\` for project ids and names, or pass --repo for a setup on another host.`
    )
  }
  const { selectedGitMemberIds, memberBaseBranches } = await resolveProjectMemberSelection(
    flags,
    client,
    setup
  )
  return {
    repo: `id:${setup.repoId}`,
    ...(selectedGitMemberIds ? { selectedGitMemberIds } : {}),
    ...(memberBaseBranches ? { memberBaseBranches } : {})
  }
}

/** A refused replay says nothing about the start it repeats, which may have made its worktree. */
function explainRefusedReplay(error: unknown, flags: Map<string, string | boolean>): unknown {
  const requestId = readRetryRequestFlag(flags)
  if (!requestId || !(error instanceof RuntimeClientError)) {
    return error
  }
  const serverFlag = followUpServerFlag(flags)
  const query = `orca orchestration request-show --request ${requestId}${serverFlag ? ` ${serverFlag}` : ''}`
  return new RuntimeClientError(
    error.code,
    `${error.message} This only stopped the replay; the earlier start may have succeeded. Run \`${query}\` before starting this Task again, and keep the same --retry-request ID.`,
    { orchestrationRequestId: requestId, requestSent: false }
  )
}

/** Checked on the connection that sends the start: an older host would check out every repository. */
export function workerStartMemberCheck(
  params: Record<string, unknown>,
  flags: Map<string, string | boolean>
): Pick<RuntimeCallOptions, 'requestSelection'> | undefined {
  if (!selectsProjectMembers(params)) {
    return undefined
  }
  return {
    requestSelection: {
      separateSocketRefusal:
        "worker-start --member and --member-base can't go through a paired machine's WSL host. Nothing was sent; run it inside that WSL host.",
      paramsForStatus(raw) {
        if (
          !readStatusCapabilities(raw)?.includes(
            ORCHESTRATION_WORKER_START_MEMBERS_RUNTIME_CAPABILITY
          )
        ) {
          throw explainRefusedReplay(
            new RuntimeClientError(
              'incompatible_runtime',
              'The Orca running the worker is too old for worker-start --member or --member-base. Update or restart it and try again. Nothing was sent.',
              {
                requestSent: false,
                requires: ORCHESTRATION_WORKER_START_MEMBERS_RUNTIME_CAPABILITY
              }
            ),
            flags
          )
        }
        return params
      }
    }
  }
}
