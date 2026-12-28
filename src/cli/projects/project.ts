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
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  formatProjectHostSetupCreateResult,
  formatProjectHostSetupDeleteResult,
  formatProjectHostSetupList,
  formatProjectHostSetupResult,
  formatProjectHostSetupUpdateResult,
  formatProjectList
} from './project-format'
import { printResult } from '../output/command-result-output'
import { withoutEmbeddedIconData } from './project-list-icon'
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
import { normalizeProjectTag, projectsWithCliTags } from '../../shared/project/project-tags'
import { findProjectSetups, resolveProjectIdSelector } from './project-selector'
import { resolveRepoPathArgument, resolveSetupPathArgument } from './repo-path-arguments'
import { resolveWorktreeBasePathArgument } from './worktree-base-path-argument'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  assertCliCanSetUpFolder,
  callProjectHostSetup,
  getSetupUpdatePathHostId
} from './project-host-setup-rpc'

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

export const PROJECT_HANDLERS: Record<string, CommandHandler> = {
  'project list': async ({ client, json, flags }) => {
    const response = await client.call<{ projects: Project[] }>('project.list')
    // Raw value: normalizeProjectTag trims it and rejects control characters, as Settings does.
    const tagFilter = getPresentStringFlag(flags, 'tag')
    const wanted = tagFilter === undefined ? undefined : normalizeProjectTag(tagFilter)
    if (wanted === null) {
      throw new RuntimeClientError('invalid_argument', '--tag requires a non-empty tag')
    }
    const tagged = projectsWithCliTags(response.result.projects, wanted)
    const projects = json ? tagged.map(withoutEmbeddedIconData) : tagged
    printResult({ ...response, result: { ...response.result, projects } }, json, formatProjectList)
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
    await assertCliCanSetUpFolder(client, args)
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
        'Project setup clone',
        '--destination'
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
      worktreeBasePath: await resolveWorktreeBasePathArgument(
        getOptionalStringFlag(flags, 'worktree-base-path'),
        client,
        { hostId }
      ),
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
        worktreeBasePath: await resolveWorktreeBasePathArgument(
          getOptionalStringFlagAllowingEmpty(flags, 'worktree-base-path'),
          client,
          { hostId, setupId }
        ),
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
