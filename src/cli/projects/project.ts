import { isRepoKeyedProjectId } from '../../shared/project/host-setup/project-host-setup-projection'
import type {
  Project,
  ProjectHostSetup,
  ProjectHostSetupCloneArgs,
  ProjectHostSetupCreateArgs,
  ProjectHostSetupCreateResult,
  ProjectHostSetupDeleteResult,
  ProjectHostSetupExistingFolderArgs,
  ProjectHostSetupResult,
  ProjectHostSetupUpdateArgs,
  ProjectHostSetupUpdateResult
} from '../../shared/project/project-types'
import {
  getSshTargetIdForExecutionHost,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  formatProjectHostSetupCreateResult,
  formatProjectHostSetupDeleteResult,
  formatProjectHostSetupList,
  formatProjectGroupList,
  formatProjectHostSetupResult,
  formatProjectHostSetupUpdateResult,
  formatProjectList
} from './project-format'
import { printResult } from '../output/command-result-output'
import {
  hostFilterMatchesHostId,
  parseHostFlag,
  resolveHostFlagTarget
} from '../hosts/execution-host-flag'
import {
  getOptionalRepoKind,
  getOptionalStringFlag,
  getOptionalStringFlagAllowingEmpty,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { findProjectSetups, resolveProjectIdSelector } from './project-selector'
import { resolveRepoPathArgument } from './repo-path-arguments'
import { RuntimeClientError } from '../runtime/connection/types'
import { callProjectHostSetup, getSetupUpdatePathHostId } from './project-host-setup-rpc'

async function getResolvedHostId(
  flags: Map<string, string | boolean>,
  client: HandlerContext['client']
): Promise<ExecutionHostId> {
  const host = await resolveHostFlagTarget(flags, client)
  if (!host) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --host')
  }
  return host.id
}

// The runtime rejects SSH setup operations regardless of target existence; preserve that refusal.
async function getRequiredHostId(
  flags: Map<string, string | boolean>,
  client: HandlerContext['client']
): Promise<ExecutionHostId> {
  const host = parseHostFlag(flags)
  if (!host) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --host')
  }
  if (host.kind !== 'alias') {
    return host.id
  }
  // Bare aliases must resolve to an id before they can be forwarded.
  const resolved = await resolveHostFlagTarget(flags, client)
  if (!resolved) {
    throw new RuntimeClientError('invalid_argument', 'Missing required --host')
  }
  return resolved.id
}

// Older hosts drop hostId and pick the first setup twin; refuse unsupported host targeting.
async function getOptionalSetupHostId(
  flags: Map<string, string | boolean>,
  client: HandlerContext['client']
): Promise<ExecutionHostId | undefined> {
  if (!flags.has('host')) {
    return undefined
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Orca server cannot pick a project setup by host yet. Update Orca on the server and try again.'
    )
  }
  // Unresolved, like the setup paths: a removed SSH target's stale setup must stay deletable.
  return await getRequiredHostId(flags, client)
}

function resolveSetupPathArgument(
  rawPath: string,
  cwd: string,
  client: HandlerContext['client'],
  hostId: ExecutionHostId | undefined,
  subject: string
): string {
  // SSH paths belong to the target filesystem, even when the runtime connection itself is local.
  const pathIsOffClient = client.isRemote || getSshTargetIdForExecutionHost(hostId) !== null
  return resolveRepoPathArgument(rawPath, cwd, pathIsOffClient, subject)
}

export const PROJECT_HANDLERS: Record<string, CommandHandler> = {
  'project list': async ({ client, json }) => {
    const result = await client.call<{ projects: Project[] }>('project.list')
    printResult(result, json, formatProjectList)
  },
  'project-group list': async ({ client, json }) => {
    const result = await client.call<{ groups: ProjectGroup[] }>('projectGroup.list')
    printResult(result, json, formatProjectGroupList)
  },
  'project setups': async ({ flags, client, json }) => {
    const projectFilter = getOptionalStringFlag(flags, 'project')
    const hostFilter = await resolveHostFlagTarget(flags, client)
    const result = await callProjectHostSetup<{ setups: ProjectHostSetup[] }>(
      client,
      'projectHostSetup.list'
    )
    const projectSetups =
      projectFilter === undefined
        ? result.result.setups
        : await findProjectSetups(client, result.result.setups, projectFilter)
    const setups = projectSetups.filter(
      (setup) => hostFilter === undefined || hostFilterMatchesHostId(hostFilter, setup.hostId)
    )
    printResult({ ...result, result: { setups } }, json, formatProjectHostSetupList)
  },
  'project setup-existing-folder': async ({ flags, client, cwd, json }) => {
    const rawPath = getRequiredStringFlag(flags, 'path')
    const kind = getOptionalRepoKind(flags)
    const hostId = await getRequiredHostId(flags, client)
    const args: ProjectHostSetupExistingFolderArgs = {
      hostId,
      path: resolveSetupPathArgument(rawPath, cwd, client, hostId, 'Remote project setup'),
      kind,
      displayName: getOptionalStringFlag(flags, 'display-name'),
      // Last, so a bad local flag fails before the name lookup reaches the server.
      projectId: await resolveProjectIdSelector(client, getRequiredStringFlag(flags, 'project'))
    }
    if (kind === 'folder' && isRepoKeyedProjectId(args.projectId)) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use the Orca app to link folders across hosts. The CLI cannot verify the source folder.'
      )
    }
    const result = await callProjectHostSetup<{ result: ProjectHostSetupResult }>(
      client,
      'projectHostSetup.setupExistingFolder',
      args
    )
    printResult(result, json, formatProjectHostSetupResult)
  },
  'project setup-clone': async ({ flags, client, cwd, json }) => {
    const rawDestination = getRequiredStringFlag(flags, 'destination')
    const args: ProjectHostSetupCloneArgs = {
      hostId: await getRequiredHostId(flags, client),
      url: getRequiredStringFlag(flags, 'url'),
      destination: resolveRepoPathArgument(
        rawDestination,
        cwd,
        client.isRemote,
        'Project setup clone'
      ),
      folderName: getOptionalStringFlag(flags, 'folder-name'),
      displayName: getOptionalStringFlag(flags, 'display-name'),
      projectId: await resolveProjectIdSelector(client, getRequiredStringFlag(flags, 'project'))
    }
    const result = await callProjectHostSetup<{ result: ProjectHostSetupResult }>(
      client,
      'projectHostSetup.clone',
      args
    )
    printResult(result, json, formatProjectHostSetupResult)
  },
  'project setup-create': async ({ flags, client, cwd, json }) => {
    const path = getOptionalStringFlag(flags, 'path')
    const kind = getOptionalRepoKind(flags)
    // Resolve SSH targets to reject nonexistent hosts; runtime metadata may precede provisioning.
    const hostId = await getResolvedHostId(flags, client)
    const args: ProjectHostSetupCreateArgs = {
      hostId,
      setupId: getOptionalStringFlag(flags, 'setup-id'),
      path:
        path === undefined
          ? undefined
          : resolveSetupPathArgument(path, cwd, client, hostId, 'Project setup create'),
      kind,
      displayName: getOptionalStringFlag(flags, 'display-name'),
      worktreeBasePath: getOptionalStringFlag(flags, 'worktree-base-path'),
      gitUsername: getOptionalStringFlag(flags, 'git-username'),
      setupState: getOptionalSetupState(flags),
      setupMethod: getOptionalIndependentSetupMethod(flags),
      projectId: await resolveProjectIdSelector(client, getRequiredStringFlag(flags, 'project'))
    }
    const result = await callProjectHostSetup<{ result: ProjectHostSetupCreateResult }>(
      client,
      'projectHostSetup.create',
      args
    )
    printResult(result, json, formatProjectHostSetupCreateResult)
  },
  'project setup-update': async ({ flags, client, cwd, json }) => {
    // An explicitly empty --path must fail: the update would report success while keeping the old path.
    const path = getPresentStringFlag(flags, 'path')
    const setupId = getRequiredStringFlag(flags, 'setup')
    const kind = getOptionalRepoKind(flags)
    const hostId = await getOptionalSetupHostId(flags, client)
    const args: ProjectHostSetupUpdateArgs = {
      setupId,
      hostId,
      updates: {
        displayName: getOptionalStringFlag(flags, 'display-name'),
        path:
          path === undefined
            ? undefined
            : resolveSetupPathArgument(
                path,
                cwd,
                client,
                await getSetupUpdatePathHostId(client, setupId, hostId),
                'Project setup update'
              ),
        worktreeBasePath: getOptionalStringFlagAllowingEmpty(flags, 'worktree-base-path'),
        gitUsername: getOptionalStringFlagAllowingEmpty(flags, 'git-username'),
        kind,
        setupState: getOptionalSetupState(flags),
        setupMethod: getOptionalSetupMethod(flags)
      }
    }
    const result = await callProjectHostSetup<{ result: ProjectHostSetupUpdateResult }>(
      client,
      'projectHostSetup.update',
      args
    )
    printResult(result, json, formatProjectHostSetupUpdateResult)
  },
  'project setup-delete': async ({ flags, client, json }) => {
    const result = await callProjectHostSetup<{ result: ProjectHostSetupDeleteResult }>(
      client,
      'projectHostSetup.delete',
      {
        setupId: getRequiredStringFlag(flags, 'setup'),
        hostId: await getOptionalSetupHostId(flags, client),
        force: flags.get('force') === true
      }
    )
    printResult(result, json, formatProjectHostSetupDeleteResult)
  }
}

function getOptionalSetupState(
  flags: Map<string, string | boolean>
): ProjectHostSetupUpdateArgs['updates']['setupState'] {
  const state = getOptionalStringFlag(flags, 'state')
  if (state === undefined) {
    return undefined
  }
  if (
    state === 'ready' ||
    state === 'not-set-up' ||
    state === 'setting-up' ||
    state === 'error' ||
    state === 'unsupported'
  ) {
    return state
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--state must be ready, not-set-up, setting-up, error, or unsupported'
  )
}

function getOptionalIndependentSetupMethod(
  flags: Map<string, string | boolean>
): ProjectHostSetupCreateArgs['setupMethod'] {
  const method = getOptionalStringFlag(flags, 'method')
  if (method === undefined) {
    return undefined
  }
  if (method === 'imported-existing-folder' || method === 'cloned' || method === 'provisioned') {
    return method
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--method must be imported-existing-folder, cloned, or provisioned'
  )
}

function getOptionalSetupMethod(
  flags: Map<string, string | boolean>
): ProjectHostSetupUpdateArgs['updates']['setupMethod'] {
  const method = getOptionalStringFlag(flags, 'method')
  if (method === undefined) {
    return undefined
  }
  if (
    method === 'legacy-repo' ||
    method === 'imported-existing-folder' ||
    method === 'cloned' ||
    method === 'provisioned'
  ) {
    return method
  }
  throw new RuntimeClientError(
    'invalid_argument',
    '--method must be legacy-repo, imported-existing-folder, cloned, or provisioned'
  )
}
