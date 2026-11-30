// Single resolver for "which agent, which Home, which target" for a workspace:
// inside a teammate workspace (`person:`), projects the teammate's Home and routes actions to that
// workspace's runtime environment (failing closed when none exists); outside, leaves behavior unchanged.
import { useAppStore } from '@/store'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { botHostTarget } from '@/lib/bot-hosts'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import {
  isTeammateViewOwner,
  teammateViewOwner
} from '@/runtime/teammate-view/teammate-view-owner-name'
import type { Bot } from '../../../../shared/bot-types'
import { botHome, type BotHomeOf } from '../../../../shared/bots/bot-home-of'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export type WorkspaceAgentContext = {
  /** The agent as seen in this workspace (`chatSessionId` is this workspace's Home). */
  agent: Bot
  /** The workspace key tab activation and history target (`person:` in a teammate view, else `folder:`). */
  workspaceId: string
  /** The Home chat session id for this workspace (`share.homeSessionId` in `person:`, else `agent.chatSessionId`). */
  homeSessionId: string | null
  /** Whose Home this workspace is (`'owner'` outside `person:`, `{ accountId }` inside). */
  person: BotHomeOf
  /** Non-null when acting inside a viewed teammate workspace. */
  teammateWorkspace: PersonWorkspaceKey | null
  /** The host that owns the agent catalog entry (used to refresh the catalog). */
  catalogHostId: ExecutionHostId
}

export const TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE = 'teammate_workspace_action_unavailable'

type CatalogCache = {
  homes: Map<string, Bot>
  projected: Map<string, Bot>
}

// Each catalog snapshot is replaced on change; cache indexes and teammate projections per snapshot
// so repeated render lookups stay O(1) and keep stable object references.
const catalogCaches = new WeakMap<readonly Bot[], CatalogCache>()

function catalogCacheFor(agents: readonly Bot[]): CatalogCache {
  let cache = catalogCaches.get(agents)
  if (!cache) {
    const homes = new Map<string, Bot>()
    for (const agent of agents) {
      const home = folderWorkspaceKey(agent.folderWorkspaceId)
      // First wins, as a search from the start would: unqualified, and qualified by host.
      if (!homes.has(home)) {
        homes.set(home, agent)
      }
      const onHost = `${agent.hostId}\0${home}`
      if (!homes.has(onHost)) {
        homes.set(onHost, agent)
      }
    }
    cache = { homes, projected: new Map() }
    catalogCaches.set(agents, cache)
  }
  return cache
}

/** Normalizes a tab's execution host when resolving a teammate workspace against the catalog. */
function catalogHostForTeammateWorkspace(
  workspaceId: PersonWorkspaceKey,
  hostId: ExecutionHostId | undefined
): ExecutionHostId | undefined | null {
  if (!hostId) {
    return undefined
  }
  const parsed = parseExecutionHostId(hostId)
  if (parsed?.kind === 'runtime' && isTeammateViewOwner(parsed.environmentId)) {
    return parsed.environmentId === teammateViewOwner(workspaceId) ? LOCAL_EXECUTION_HOST_ID : null
  }
  return hostId
}

function findCatalogAgentForPerson(
  agents: readonly Bot[],
  cache: CatalogCache,
  workspaceId: PersonWorkspaceKey,
  hostId: ExecutionHostId | undefined
): Bot | null {
  const person = parsePersonWorkspaceKey(workspaceId)
  if (!person) {
    return null
  }
  const lookupHost = catalogHostForTeammateWorkspace(workspaceId, hostId)
  if (lookupHost === null) {
    return null
  }
  const physical = folderWorkspaceKey(person.folderWorkspaceId)
  const indexed = cache.homes.get(lookupHost ? `${lookupHost}\0${physical}` : physical) ?? null
  if (indexed && indexed.id === person.botId) {
    return indexed
  }
  return (
    agents.find(
      (entry) =>
        entry.id === person.botId &&
        entry.folderWorkspaceId === person.folderWorkspaceId &&
        (!lookupHost || entry.hostId === lookupHost)
    ) ?? null
  )
}

function projectAgentForTeammate(
  cache: CatalogCache,
  workspaceId: PersonWorkspaceKey,
  base: Bot,
  accountId: string
): Bot {
  const cacheKey = `${base.hostId}\0${base.id}\0${workspaceId}`
  let projected = cache.projected.get(cacheKey)
  if (!projected) {
    const homeSessionId = botHome(base, { accountId })
    projected =
      base.chatSessionId === homeSessionId ? base : { ...base, chatSessionId: homeSessionId }
    cache.projected.set(cacheKey, projected)
  }
  return projected
}

/** Resolves the agent, Home pointer, and workspace identity for `workspaceId` from `agents`. */
export function resolveWorkspaceAgent(
  agents: readonly Bot[],
  workspaceId: string | null,
  hostId?: ExecutionHostId
): WorkspaceAgentContext | null {
  if (!workspaceId || agents.length === 0) {
    return null
  }
  const cache = catalogCacheFor(agents)
  if (isPersonWorkspaceKey(workspaceId)) {
    const person = parsePersonWorkspaceKey(workspaceId)
    if (!person) {
      return null
    }
    const base = findCatalogAgentForPerson(agents, cache, workspaceId, hostId)
    if (!base) {
      return null
    }
    const agent = projectAgentForTeammate(cache, workspaceId, base, person.accountId)
    return {
      agent,
      workspaceId,
      homeSessionId: agent.chatSessionId,
      person: { accountId: person.accountId },
      teammateWorkspace: workspaceId,
      catalogHostId: base.hostId
    }
  }
  const agent = cache.homes.get(hostId ? `${hostId}\0${workspaceId}` : workspaceId) ?? null
  if (!agent) {
    return null
  }
  return {
    agent,
    workspaceId: folderWorkspaceKey(agent.folderWorkspaceId),
    homeSessionId: agent.chatSessionId,
    person: 'owner',
    teammateWorkspace: null,
    catalogHostId: agent.hostId
  }
}

/** Resolves action context from an agent and the workspace the action was invoked in. */
export function resolveWorkspaceAgentForAction(
  agent: Bot,
  workspaceId?: string | null
): WorkspaceAgentContext {
  if (workspaceId && isPersonWorkspaceKey(workspaceId)) {
    const resolved =
      resolveWorkspaceAgent(readBots(), workspaceId) ?? resolveWorkspaceAgent([agent], workspaceId)
    if (resolved) {
      return resolved
    }
    const person = parsePersonWorkspaceKey(workspaceId)!
    return {
      agent: agent.chatSessionId === null ? agent : { ...agent, chatSessionId: null },
      workspaceId,
      homeSessionId: null,
      person: { accountId: person.accountId },
      teammateWorkspace: workspaceId,
      catalogHostId: agent.hostId
    }
  }
  return {
    agent,
    workspaceId: folderWorkspaceKey(agent.folderWorkspaceId),
    homeSessionId: agent.chatSessionId,
    person: 'owner',
    teammateWorkspace: null,
    catalogHostId: agent.hostId
  }
}

/**
 * The RPC target for actions in a resolved workspace. Outside a teammate view, uses the agent's
 * host. Inside a teammate view, routes through that workspace's owning runtime environment and
 * returns `null` when none exists rather than falling back to the owner's local host.
 */
export function resolveWorkspaceAgentRpcTarget(
  context: Pick<WorkspaceAgentContext, 'teammateWorkspace' | 'catalogHostId'>
): RuntimeClientTarget | null {
  if (context.teammateWorkspace === null) {
    return botHostTarget(context.catalogHostId)
  }
  const environmentId = runtimeEnvironmentIdOrLocalUnlessTwin(
    useAppStore.getState(),
    context.teammateWorkspace
  )
  return environmentId ? runtimeTargetForOwnerEnvironment(environmentId) : null
}

/** `resolveWorkspaceAgentRpcTarget` that fails closed when a teammate workspace has no view target. */
export function requireWorkspaceAgentRpcTarget(
  context: Pick<WorkspaceAgentContext, 'teammateWorkspace' | 'catalogHostId'>
): RuntimeClientTarget {
  const target = resolveWorkspaceAgentRpcTarget(context)
  if (!target) {
    throw new Error(TEAMMATE_WORKSPACE_ACTION_UNAVAILABLE)
  }
  return target
}
