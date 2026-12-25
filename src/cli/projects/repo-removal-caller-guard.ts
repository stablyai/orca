import {
  canonicalExecutionHostId,
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { Repo } from '../../shared/repository/repo-types'
import { splitWorktreeId } from '../../shared/worktree/id'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  resolveLocalRuntimeCaller,
  type CallerTerminalLookupClient
} from '../workspaces/worktree-removal-caller-in-target'

type RepoShowPayload = {
  repo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'> & { path?: string }
}

/** The slice of RuntimeClient needed to verify whether the caller lives inside the target repo. */
export type RepoCallerLookupClient = CallerTerminalLookupClient & {
  call(
    method: 'repo.show',
    params: { repo: string; repoHostId?: ExecutionHostId }
  ): Promise<{ result: RepoShowPayload }>
}

/** The exact repo row verified by the self-removal guard, ready to forward to `repo.rm`. */
export type ResolvedRepoRemovalTarget = {
  repo: string
  repoHostId: ExecutionHostId
}

const NO_SIBLING_REPO_CODES = new Set(['repo_not_found', 'selector_ambiguous', 'invalid_params'])

/**
 * Project removal stops every terminal and agent session owned by the repo before answering, so
 * refuse upfront if the caller runs inside a worktree belonging to that repo. Returns the exact
 * resolved target whenever `repo.show` ran so `repo.rm` cannot resolve a different row later.
 */
export async function refuseRepoRemovalFromOwnSession(
  client: RepoCallerLookupClient,
  repoSelector: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<ResolvedRepoRemovalTarget | undefined> {
  const caller = await resolveLocalRuntimeCaller(client, env)
  if (!caller) {
    return undefined
  }
  const callerRepoId = splitWorktreeId(caller.worktreeId)?.repoId
  if (!callerRepoId) {
    return undefined
  }
  const { repo: targetRepo } = (await client.call('repo.show', { repo: repoSelector })).result
  const targetHostId = getRepoExecutionHostId(targetRepo)
  const resolvedTarget: ResolvedRepoRemovalTarget = {
    repo: `id:${targetRepo.id}`,
    repoHostId: targetHostId
  }
  if (callerRepoId !== targetRepo.id) {
    return resolvedTarget
  }
  // Teardown fences by getRepoSshConnectionId (mapping a `runtime:` stamp with null connectionId to local),
  // unless a surviving non-runtime sibling shares that fence (ProjectTerminalStop.projectSiblingSharesFence).
  const teardownHostId = getConnectionExecutionHostId(getRepoSshConnectionId(targetRepo))
  if (
    caller.executionHostId !== undefined &&
    !executionHostIdsMatch(caller.executionHostId, targetHostId) &&
    (!executionHostIdsMatch(caller.executionHostId, teardownHostId) ||
      (await hasSurvivingFenceSibling(client, targetRepo, targetHostId, teardownHostId)))
  ) {
    return resolvedTarget
  }
  const targetLabel = targetRepo.path ?? targetRepo.id
  if (caller.kind === 'terminal') {
    throw new RuntimeClientError(
      'caller_terminal_in_target_repo',
      `orca repo rm would stop the terminal running it (${caller.handle}): that terminal belongs to the repo being removed, ${targetLabel}. Nothing was removed.`,
      {
        callerTerminal: caller.handle,
        repoId: targetRepo.id,
        nextSteps: ['Run the same command from a terminal or session outside this repo.']
      }
    )
  }
  throw new RuntimeClientError(
    'caller_session_in_target_repo',
    `orca repo rm would stop the agent session running it (${caller.address}): that session belongs to the repo being removed, ${targetLabel}. Nothing was removed.`,
    {
      callerSession: caller.address,
      repoId: targetRepo.id,
      nextSteps: ['Run the same command from a terminal or session outside this repo.']
    }
  )
}

function executionHostIdsMatch(a: ExecutionHostId, b: ExecutionHostId): boolean {
  return (canonicalExecutionHostId(a) ?? a) === (canonicalExecutionHostId(b) ?? b)
}

function hasErrorCode(error: unknown, codes: ReadonlySet<string>): boolean {
  return error instanceof RuntimeClientError && (codes.has(error.code) || codes.has(error.message))
}

async function hasSurvivingFenceSibling(
  client: RepoCallerLookupClient,
  targetRepo: Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>,
  targetHostId: ExecutionHostId,
  teardownHostId: ExecutionHostId
): Promise<boolean> {
  if (parseExecutionHostId(targetHostId)?.kind !== 'runtime') {
    return false
  }
  try {
    const { repo: sibling } = (
      await client.call('repo.show', {
        repo: `id:${targetRepo.id}`,
        repoHostId: teardownHostId
      })
    ).result
    const siblingHostId = getRepoExecutionHostId(sibling)
    return (
      sibling.id === targetRepo.id &&
      parseExecutionHostId(siblingHostId)?.kind !== 'runtime' &&
      !executionHostIdsMatch(siblingHostId, targetHostId) &&
      getRepoSshConnectionId(sibling) === getRepoSshConnectionId(targetRepo)
    )
  } catch (error) {
    if (hasErrorCode(error, NO_SIBLING_REPO_CODES)) {
      return false
    }
    throw error
  }
}
