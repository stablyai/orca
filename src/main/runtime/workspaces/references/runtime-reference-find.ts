import type {
  ReferenceWorkspace,
  RuntimeReferenceAgent,
  RuntimeReferenceFindParams,
  RuntimeReferenceFindResult
} from '#shared/workspace-attachments/runtime-reference-contracts'
import {
  getWorkspaceReferenceIdentity,
  matchesWorkspaceReferenceQuery,
  parseWorkspaceReferenceQuery
} from '#shared/workspace-attachments/workspace-reference-identity'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { WorkspaceAttachmentOrigin } from '#shared/worktree/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

export type ReferenceAgentCandidate = Omit<RuntimeReferenceAgent, 'linked'> & {
  hostId: ExecutionHostId
  sessionIds?: readonly string[]
}

export type ReferenceAgentIndex = ReadonlyMap<string, readonly ReferenceAgentCandidate[]>

function originMatchesAgent(
  origin: WorkspaceAttachmentOrigin,
  agent: ReferenceAgentCandidate
): boolean {
  if (origin.hostId !== agent.hostId || (origin.agent && origin.agent !== agent.agent)) {
    return false
  }
  // Pane keys are reused; only session identity proves the agent link.
  return Boolean(origin.sessionId && agent.sessionIds?.includes(origin.sessionId))
}

type SearchedWorkspace = Pick<
  ReferenceWorkspace,
  'id' | 'hostId' | 'name' | 'repo' | 'kind' | 'isArchived' | 'linkedItems'
>
type ReferenceMatch = RuntimeReferenceFindResult['matches'][number]

export async function findWorkspaceReferences(
  params: RuntimeReferenceFindParams,
  source: {
    workspaces: readonly SearchedWorkspace[]
    agents: (
      workspaceKeys: ReadonlySet<string>
    ) => ReferenceAgentIndex | Promise<ReferenceAgentIndex>
  }
): Promise<RuntimeReferenceFindResult> {
  if (params.worktree && params.repo) {
    throw new Error('Use either --worktree or --repo, not both.')
  }
  const limit = params.limit ?? 50
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error('Reference limit must be a positive integer.')
  }
  const { matches, workspaceKeys, truncated } = matchLinkedItems(params, source.workspaces, limit)
  if (matches.length) {
    const agents = await source.agents(workspaceKeys)
    for (const match of matches) {
      match.agents = agentsForMatch(match, agents)
    }
  }
  return {
    kind: 'reference_matches',
    query: params.query,
    scope: {
      source: 'stored-metadata',
      ...(params.worktree ? { worktree: params.worktree } : {}),
      ...(params.repo ? { repo: params.repo } : {}),
      includeArchived: params.includeArchived === true
    },
    truncated,
    matches
  }
}

/** The linked items the query names, each with its workspace, for at most `limit` workspaces. */
function matchLinkedItems(
  params: RuntimeReferenceFindParams,
  workspaces: readonly SearchedWorkspace[],
  limit: number
): { matches: ReferenceMatch[]; workspaceKeys: ReadonlySet<string>; truncated: boolean } {
  const query = parseWorkspaceReferenceQuery(params.query)
  const matches: ReferenceMatch[] = []
  let workspaceCount = 0
  const workspaceKeys = new Set<string>()
  for (const workspace of workspaces) {
    // Why: an explicitly named workspace is wanted even when archived.
    if (workspace.isArchived && !params.includeArchived && !params.worktree) {
      continue
    }
    const references = (workspace.linkedItems ?? []).filter((item) =>
      matchesWorkspaceReferenceQuery(item, query)
    )
    if (!references.length) {
      continue
    }
    if (workspaceCount === limit) {
      return { matches, workspaceKeys, truncated: true }
    }
    workspaceCount += 1
    workspaceKeys.add(getWorktreeHostIdentity(workspace))
    for (const reference of references) {
      matches.push({
        reference: { ...reference, key: getWorkspaceReferenceIdentity(reference) },
        workspace: {
          id: workspace.id,
          name: workspace.name,
          repo: workspace.repo,
          kind: workspace.kind,
          archived: workspace.isArchived,
          ...(workspace.hostId ? { hostId: workspace.hostId } : {})
        },
        agents: []
      })
    }
  }
  return { matches, workspaceKeys, truncated: false }
}

/** Every agent in the match's workspace, marked when it added the reference itself. */
function agentsForMatch(
  match: ReferenceMatch,
  agents: ReferenceAgentIndex
): RuntimeReferenceAgent[] {
  const candidates = agents.get(getWorktreeHostIdentity(match.workspace)) ?? []
  return candidates.map((candidate) => {
    const { hostId: _hostId, sessionIds: _sessionIds, ...agent } = candidate
    return {
      ...agent,
      linked:
        match.reference.origins?.some((origin) => originMatchesAgent(origin, candidate)) ?? false
    }
  })
}
