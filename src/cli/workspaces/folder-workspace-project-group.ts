import {
  getRepoExecutionHostId,
  type ParsedExecutionHost
} from '../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import { normalizeTypedName } from '../../shared/text/typed-name-normalization'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { hostFilterMatchesHostId } from '../hosts/execution-host-flag'
import type { RuntimeClient } from '../runtime/client'
import { isLaunchedByAnotherRuntime } from '../runtime/connection/runtime-source-fence'
import { RuntimeClientError } from '../runtime/connection/types'
import { getCallerFolderWorkspaceKey } from '../workspace-selection/caller-folder-workspace'

export type ProjectGroupSummary = {
  id: string
  name: string
  hostId: string
  parentPath: string | null
}

function summarizeProjectGroup(group: ProjectGroup): ProjectGroupSummary {
  return {
    id: group.id,
    name: group.name,
    hostId: getRepoExecutionHostId(group),
    parentPath: group.parentPath
  }
}

function formatGroupChoiceHint(group: ProjectGroup): string {
  const hostId = getRepoExecutionHostId(group)
  const location = group.parentPath ? `${hostId}, ${group.parentPath}` : hostId
  return `Use --project-group ${quoteCliCommandArgument(group.id)} for ${group.name} (${location}).`
}

async function listProjectGroups(client: RuntimeClient): Promise<ProjectGroup[]> {
  try {
    return (await client.call<{ groups: ProjectGroup[] }>('projectGroup.list')).result.groups
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca server does not support project groups yet. Update Orca on the server and try again.'
      )
    }
    throw error
  }
}

/** Pure group selection: exact id first, then normalized name, with optional host disambiguation. */
export function selectProjectGroup(
  groups: readonly ProjectGroup[],
  selector: string,
  host?: ParsedExecutionHost,
  selectorLabel = `--project-group ${selector}`
): ProjectGroup {
  const byId = groups.find((group) => group.id === selector)
  if (byId) {
    if (host && !hostFilterMatchesHostId(host, getRepoExecutionHostId(byId))) {
      const actualHost = getRepoExecutionHostId(byId)
      throw new RuntimeClientError(
        'invalid_argument',
        `Project group ${byId.name} (${byId.id}) is on host ${actualHost}, not ${host.id}.`,
        {
          knownProjectGroups: [summarizeProjectGroup(byId)],
          nextSteps: [`Omit --host or pass --host ${actualHost} for ${byId.name}.`]
        }
      )
    }
    return byId
  }

  const normalized = normalizeTypedName(selector)
  const named = groups.filter((group) => normalizeTypedName(group.name) === normalized)
  const matched = host
    ? named.filter((group) => hostFilterMatchesHostId(host, getRepoExecutionHostId(group)))
    : named

  if (matched.length === 1) {
    return matched[0]
  }
  if (matched.length > 1) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Ambiguous ${selectorLabel}: ${matched.length} project groups match that name. Use the project group id.`,
      {
        knownProjectGroups: matched.map(summarizeProjectGroup),
        nextSteps: matched.map(formatGroupChoiceHint)
      }
    )
  }
  if (host && named.length > 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Project group ${selector} was not found on host ${host.id}.`,
      {
        knownProjectGroups: named.map(summarizeProjectGroup),
        nextSteps: named.map(
          (group) =>
            `Use --host ${getRepoExecutionHostId(group)} --project-group ${quoteCliCommandArgument(group.id)} for ${group.name}.`
        )
      }
    )
  }
  throw new RuntimeClientError('selector_not_found', `Project group not found: ${selector}.`, {
    knownProjectGroups: groups.map(summarizeProjectGroup),
    nextSteps: [
      'Check the group name in the Orca sidebar, create it there first, or pass the group id from ORCA_PROJECT_GROUP_ID inside a folder workspace terminal.'
    ]
  })
}

async function resolveCallerProjectGroupId(client: RuntimeClient): Promise<string | undefined> {
  if (isLaunchedByAnotherRuntime(process.env, client.userDataPath)) {
    return undefined
  }
  const envGroupId = process.env.ORCA_PROJECT_GROUP_ID?.trim()
  if (envGroupId) {
    return envGroupId
  }
  const callerFolderKey = getCallerFolderWorkspaceKey()
  const folderId = callerFolderKey ? folderIdOfSelector(callerFolderKey) : undefined
  if (!folderId) {
    return undefined
  }
  try {
    const folders = await client.call<{ folderWorkspaces: FolderWorkspace[] }>(
      'folderWorkspace.list'
    )
    return folders.result.folderWorkspaces.find((workspace) => workspace.id === folderId)
      ?.projectGroupId
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      return undefined
    }
    throw error
  }
}

export async function resolveProjectGroupSelector(
  client: RuntimeClient,
  selector: string,
  host?: ParsedExecutionHost
): Promise<ProjectGroup> {
  if (selector === 'current') {
    if (client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'current resolves from this machine’s terminal environment and cannot be used against a remote runtime. Pass an explicit project group id or name.',
        {
          nextSteps: [
            'Pass --project-group <id-or-name> for the project group on that server (check the desktop sidebar or ORCA_PROJECT_GROUP_ID in a folder workspace terminal there).',
            "For this machine's own project group, rerun with --environment local."
          ]
        }
      )
    }
    const groupId = await resolveCallerProjectGroupId(client)
    if (!groupId) {
      throw new RuntimeClientError(
        'selector_not_found',
        'Cannot resolve --project-group current: this shell is not running inside a folder workspace terminal.',
        {
          nextSteps: [
            'Pass --project-group <id-or-name> using the group name from the Orca sidebar or ORCA_PROJECT_GROUP_ID from a folder workspace terminal.'
          ]
        }
      )
    }
    const groups = await listProjectGroups(client)
    return selectProjectGroup(groups, groupId, host, '--project-group current')
  }

  const groups = await listProjectGroups(client)
  return selectProjectGroup(groups, selector, host)
}
