import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { normalizeTypedName } from '../../shared/text/typed-name-normalization'
import { attachCliErrorData } from '../workspaces/worktree-setup-decision-recovery'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

export type ProjectGroupListResult = {
  groups: ProjectGroup[]
}

function groupListCommand(serverFlag?: string): string {
  return `orca repo group list${serverFlag ? ` ${serverFlag}` : ''}`
}

function ambiguousProjectGroupError(
  matches: readonly ProjectGroup[],
  selector: string,
  serverFlag?: string
): RuntimeClientError {
  const listCommand = groupListCommand(serverFlag)
  return new RuntimeClientError(
    'invalid_argument',
    `Ambiguous --group "${selector}": matched ${matches.length} project groups. Use the group id.`,
    {
      groupSelector: selector,
      groups: matches.map((group) => ({
        id: group.id,
        name: group.name,
        ...(group.parentGroupId ? { parentGroupId: group.parentGroupId } : {})
      })),
      nextSteps: [
        ...matches.map((group) => `Use --group ${group.id} for "${group.name}" (${group.id}).`),
        `Run \`${listCommand}\` to see project group ids and names.`
      ]
    }
  )
}

function resolveProjectGroupSelector(
  groups: readonly ProjectGroup[],
  selector: string,
  serverFlag?: string
): ProjectGroup {
  const byId = groups.filter((group) => group.id === selector)
  if (byId.length === 1) {
    return byId[0]
  }
  if (byId.length > 1) {
    throw ambiguousProjectGroupError(byId, selector, serverFlag)
  }
  const normalized = normalizeTypedName(selector)
  const byName =
    normalized.length === 0
      ? []
      : groups.filter((group) => normalizeTypedName(group.name) === normalized)
  if (byName.length === 1) {
    return byName[0]
  }
  if (byName.length > 1) {
    throw ambiguousProjectGroupError(byName, selector, serverFlag)
  }
  const listCommand = groupListCommand(serverFlag)
  throw new RuntimeClientError(
    'invalid_argument',
    `Project group "${selector}" was not found. Run \`${listCommand}\` to see group ids and names.`,
    {
      groupSelector: selector,
      nextSteps: [`Run \`${listCommand}\` to see project group ids and names.`]
    }
  )
}

export async function resolveOptionalTargetProjectGroup(
  client: RuntimeClient,
  groupSelector: string | undefined,
  serverFlag?: string
): Promise<ProjectGroup | undefined> {
  if (groupSelector === undefined) {
    return undefined
  }
  const { groups } = (await client.call<ProjectGroupListResult>('projectGroup.list')).result
  return resolveProjectGroupSelector(groups, groupSelector, serverFlag)
}

export function repoMoveSelectorFromRow(
  row: Record<string, unknown>,
  fallbackSelector: string
): string {
  return typeof row.id === 'string' && row.id.length > 0 ? `id:${row.id}` : fallbackSelector
}

export async function moveRepoToProjectGroup(
  client: RuntimeClient,
  repoSelector: string,
  group: ProjectGroup | null,
  serverFlag?: string,
  options: { connectionId?: string | null; priorWrite?: 'added' | 'updated' } = {}
): Promise<RuntimeRpcSuccess<{ repo: Record<string, unknown> }>> {
  // Omission searches every connection. Explicit null selects a repo with no connection.
  const { connectionId } = options
  const moved = await client
    .call<{ repo: Record<string, unknown> }>('projectGroup.moveProject', {
      repo: repoSelector,
      groupId: group?.id ?? null,
      ...(connectionId === undefined ? {} : { connectionId })
    })
    .catch((error: unknown) => {
      if (!options.priorWrite || !(error instanceof RuntimeClientError)) {
        throw error
      }
      throw attachCliErrorData(error, {
        ...(error.data && typeof error.data === 'object' ? error.data : {}),
        repo: repoSelector,
        nextSteps: [
          `Repo ${repoSelector} was ${options.priorWrite}. Check its group before retrying just the group change with orca repo set.`
        ]
      })
    })
  // Hosts store an unknown group id as null and still return the row; fail instead of reporting success.
  const expectedGroupId = group?.id ?? null
  const actualGroupId =
    typeof moved.result.repo.projectGroupId === 'string' ? moved.result.repo.projectGroupId : null
  if (actualGroupId !== expectedGroupId) {
    const listCommand = groupListCommand(serverFlag)
    const saved = options.priorWrite ? `Repo ${repoSelector} was ${options.priorWrite}, but ` : ''
    const message =
      group === null
        ? options.priorWrite
          ? `${saved}its group could not be cleared. Update Orca on that host.`
          : `Project group removal was not saved for ${repoSelector}. Update Orca on that host.`
        : options.priorWrite
          ? `${saved}could not be moved into project group "${group.name}" (${group.id}). Run \`${listCommand}\` to check existing groups.`
          : `Repo ${repoSelector} could not be moved into project group "${group.name}" (${group.id}). Run \`${listCommand}\` to check existing groups.`
    throw new RuntimeClientError('incompatible_runtime', message, {
      repo: repoSelector,
      expectedGroupId,
      actualGroupId,
      nextSteps: [
        ...(options.priorWrite ? ['Retry only the group change with orca repo set.'] : []),
        `Run \`${listCommand}\` to check existing project groups.`
      ]
    })
  }
  return moved
}
