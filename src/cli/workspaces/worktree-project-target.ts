import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  normalizeExecutionHostId,
  type ParsedExecutionHost
} from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'
import { hostFilterMatchesHostId, resolveHostFlagTarget } from '../hosts/execution-host-flag'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { findProjectSetups, setupHostId } from '../projects/project-selector'
import type { RuntimeClient } from '../runtime/client'
import { relayedWslRouteFor } from '../runtime/connection/relayed-wsl-route-id'
import { MEMBER_BRANCH_RELAY_REFUSAL } from './worktree-create-capabilities'
import { RuntimeClientError } from '../runtime/connection/types'
import { getPresentNonBlankRepeatedStringFlag, getPresentStringFlag } from '../arguments/flags'
import { getFolderWorkspaceMissingRepoError } from '../workspace-selection/caller-folder-workspace'
import { resolveProjectGitMembers, type ProjectGitMembers } from './worktree-project-members'

export type ProjectCreateTarget = {
  repoSelector: string
  /** Repo ids can be shared across hosts. */
  repoHostId: string
  setup: ProjectHostSetup
}

export function hasWorkspaceProjectTarget(flags: Map<string, string | boolean>): boolean {
  return flags.has('project') || flags.has('host') || flags.has('project-host-setup')
}

export function assertWorkspaceTargetFlagsCompatible(flags: Map<string, string | boolean>): void {
  const hasProjectTarget = hasWorkspaceProjectTarget(flags)
  if (flags.has('repo') && hasProjectTarget) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Choose either --repo or project target flags, not both.'
    )
  }
  if (flags.has('host') && !flags.has('project') && !flags.has('project-host-setup')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--host requires --project unless --project-host-setup is provided.'
    )
  }
  if (flags.has('member-branch') && (flags.has('branch') || flags.has('base-branch'))) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --member-branch without --branch or --base-branch.'
    )
  }
  for (const flag of ['member', 'member-branch']) {
    if (!flags.has(flag)) {
      continue
    }
    getPresentNonBlankRepeatedStringFlag(flags, flag)
    if (!flags.has('project') && !flags.has('project-host-setup')) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--${flag} requires --project or --project-host-setup.`
      )
    }
  }
}

// Prefer the exact runtime stamp over its local alias when both setups exist.
function selectSetupOnHost(
  candidates: readonly ProjectHostSetup[],
  host: ParsedExecutionHost | undefined,
  selectorLabel: string
): ProjectHostSetup | undefined {
  if (host) {
    return (
      candidates.find((candidate) => normalizeExecutionHostId(candidate.hostId) === host.id) ??
      candidates.find((candidate) => hostFilterMatchesHostId(host, candidate.hostId))
    )
  }
  // Infer a sole host, but never choose between multiple hosts without an explicit selector.
  const hostIds = new Set(candidates.map(setupHostId))
  if (hostIds.size <= 1) {
    return candidates[0]
  }
  throw new RuntimeClientError(
    'invalid_argument',
    `Ambiguous ${selectorLabel}: it is set up on ${hostIds.size} hosts. Pass --host to choose one.`,
    {
      knownProjectHostSetups: candidates.map(summarizeSetup),
      nextSteps: [
        ...candidates.map(
          (candidate) => `Use --host ${setupHostId(candidate)} for ${candidate.path}.`
        ),
        'Run `orca host list` to see every machine you can target and the flag for each.'
      ]
    }
  )
}

function summarizeSetup(setup: ProjectHostSetup): {
  id: string
  hostId: string
  path: string
} {
  return { id: setup.id, hostId: setupHostId(setup), path: setup.path }
}

export async function resolveProjectCreateTarget(
  flags: Map<string, string | boolean>,
  client: RuntimeClient
): Promise<ProjectCreateTarget | undefined> {
  const projectHostSetupId = getPresentStringFlag(flags, 'project-host-setup')
  const projectId = getPresentStringFlag(flags, 'project')
  const host = await resolveHostFlagTarget(flags, client)
  if (!projectHostSetupId && !projectId && !host) {
    return undefined
  }
  let result: RuntimeRpcSuccess<{ setups: ProjectHostSetup[] }>
  try {
    result = await client.call<{ setups: ProjectHostSetup[] }>('projectHostSetup.list')
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server does not support project host setup yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
  const { setups } = result.result
  // Match against every setup so an exact id with no ready setup never falls through to a name.
  const candidates = (
    projectId === undefined ? setups : await findProjectSetups(client, setups, projectId)
  ).filter((candidate) => candidate.setupState === 'ready')
  // Setup ids are scoped to a host, so --host must disambiguate them too.
  const setup = projectHostSetupId
    ? selectSetupOnHost(
        candidates.filter((candidate) => candidate.id === projectHostSetupId),
        host,
        `--project-host-setup ${projectHostSetupId}`
      )
    : selectSetupOnHost(candidates, host, `--project ${projectId}`)
  if (!setup) {
    if (projectHostSetupId) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Project host setup is not ready or was not found: ${projectHostSetupId}${host ? ` on ${host.id}` : ''}`
      )
    }
    if (candidates.length === 0) {
      const serverFlag = followUpServerFlag(flags)
      const serverSuffix = serverFlag ? ` ${serverFlag}` : ''
      throw new RuntimeClientError(
        'invalid_argument',
        `No ready setup found for --project ${projectId} on any host.`,
        {
          nextSteps: [
            `Run \`orca project list${serverSuffix}\` for project ids and names, and \`orca project setups${serverSuffix}\` for where each is set up.`
          ]
        }
      )
    }
    throw new RuntimeClientError(
      'invalid_argument',
      `Project is not set up on the selected host: ${projectId}${host ? ` on ${host.id}` : ''}`,
      {
        knownProjectHostSetups: candidates.map(summarizeSetup),
        nextSteps: candidates.map(
          (candidate) => `Use --host ${setupHostId(candidate)} for ${candidate.path}.`
        )
      }
    )
  }
  return {
    repoSelector: `id:${setup.repoId}`,
    repoHostId: setupHostId(setup),
    setup
  }
}

// Why the worktree id, not the selector: a host-scoped `identity:` selector carries no repo id.
function getRepoSelectorFromWorktreeId(worktreeId: string | undefined): string | undefined {
  const separatorIndex = worktreeId?.indexOf('::') ?? -1
  if (!worktreeId || separatorIndex <= 0) {
    return undefined
  }
  return `id:${worktreeId.slice(0, separatorIndex)}`
}

/** Forward repoHostId with the repo in every lookup; the same repo can exist on multiple hosts. */
export type CliRepoTarget = { repo: string; repoHostId?: string }

export async function getCreateRepoTarget(
  flags: Map<string, string | boolean>,
  cwdParentWorktree: { worktreeId: string } | undefined,
  client: RuntimeClient,
  resolvedParentWorkspace?: string
): Promise<CliRepoTarget & ProjectGitMembers> {
  // Refuse before setup approval or launch recovery can treat a fresh launch as unconfirmed.
  if (flags.has('member-branch') && relayedWslRouteFor(client.environmentSelector)) {
    throw new RuntimeClientError('invalid_argument', MEMBER_BRANCH_RELAY_REFUSAL, {
      requestSent: false
    })
  }
  const projectTarget = await resolveProjectCreateTarget(flags, client)
  if (projectTarget) {
    return {
      repo: projectTarget.repoSelector,
      repoHostId: projectTarget.repoHostId,
      ...(await resolveProjectGitMembers(flags, client, projectTarget.setup))
    }
  }
  const explicitRepo = getPresentStringFlag(flags, 'repo')
  if (explicitRepo) {
    return { repo: explicitRepo }
  }
  const inferredRepo = getRepoSelectorFromWorktreeId(cwdParentWorktree?.worktreeId)
  if (inferredRepo) {
    return { repo: inferredRepo }
  }
  const folderError = await getFolderWorkspaceMissingRepoError(
    client,
    flags,
    resolvedParentWorkspace
  )
  if (folderError) {
    throw folderError
  }
  throw new RuntimeClientError(
    'invalid_argument',
    'Missing repo selector. Pass --repo or run from inside an Orca-managed worktree.'
  )
}
