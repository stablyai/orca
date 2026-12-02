import type {
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearWorkflowState
} from '../../../shared/linear/workspace-types'
import { buildLinearTeamUrl } from '../../../shared/linear/links'
import type { LinearClient } from '@linear/sdk'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'
import {
  readConnectionPages,
  type LinearConnection
} from '../issues/context/linear-connection-pages'

const TEAM_PAGE_SIZE = 100

type LinearConnectionPage<TNode> = {
  nodes: TNode[]
  pageInfo: { hasNextPage: boolean }
  fetchNext: () => Promise<LinearConnectionPage<TNode>>
}

type TeamLabelNode = {
  id: string
  name: string
  color: string
  isGroup: boolean
}

type TeamMemberNode = {
  id: string
  displayName: string
  name?: string | null
  email?: string | null
  avatarUrl?: string | null
}

const TEAM_STATES_QUERY = `
  query OrcaLinearTeamStates($id: String!, $first: Int!, $after: String) {
    team(id: $id) {
      id
      states(first: $first, after: $after) {
        nodes { id name type color position }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

export async function fetchAllTeamsForWorkspace(
  entry: LinearClientForWorkspace,
  signal?: AbortSignal
): Promise<LinearTeam[]> {
  signal?.throwIfAborted()
  let page = await entry.client.teams({ first: TEAM_PAGE_SIZE })
  while (page.pageInfo.hasNextPage) {
    signal?.throwIfAborted()
    await page.fetchNext()
  }
  return page.nodes.map((t) => ({
    id: t.id,
    workspaceId: entry.workspace.id,
    workspaceName: entry.workspace.organizationName,
    name: t.name,
    key: t.key,
    url:
      buildLinearTeamUrl({
        organizationUrlKey: entry.workspace.organizationUrlKey,
        teamKey: t.key
      }) ?? undefined
  }))
}

export async function fetchAllTeamStates(
  client: LinearClient,
  teamId: string,
  signal?: AbortSignal
): Promise<LinearWorkflowState[]> {
  const { nodes, hasMore } = await readConnectionPages(
    Infinity,
    async (page) => {
      signal?.throwIfAborted()
      const result = await client.client.rawRequest<
        { team?: { states?: LinearConnection<LinearWorkflowState> } | null },
        Record<string, unknown>
      >(TEAM_STATES_QUERY, { id: teamId, ...page })
      if (!result.data?.team) {
        throw new Error('Linear team was not found.')
      }
      return result.data.team.states
    },
    { pageSize: TEAM_PAGE_SIZE }
  )
  if (hasMore) {
    throw new Error('Linear did not return a complete list of workflow states.')
  }
  return nodes.sort((a, b) => a.position - b.position)
}

export async function fetchAllTeamLabels(
  team: {
    labels: (variables?: { first?: number }) => Promise<LinearConnectionPage<TeamLabelNode>>
  },
  signal?: AbortSignal
): Promise<LinearLabel[]> {
  const labels = await team.labels({ first: TEAM_PAGE_SIZE })
  while (labels.pageInfo.hasNextPage) {
    signal?.throwIfAborted()
    await labels.fetchNext()
  }
  return labels.nodes
    .filter((l) => !l.isGroup)
    .map((l) => ({ id: l.id, name: l.name, color: l.color }))
}

export async function fetchAllTeamMembers(
  team: {
    members: (variables?: { first?: number }) => Promise<LinearConnectionPage<TeamMemberNode>>
  },
  signal?: AbortSignal
): Promise<LinearMember[]> {
  const members = await team.members({ first: TEAM_PAGE_SIZE })
  while (members.pageInfo.hasNextPage) {
    signal?.throwIfAborted()
    await members.fetchNext()
  }
  return members.nodes.map((m) => ({
    id: m.id,
    displayName: m.displayName,
    name: m.name ?? undefined,
    email: m.email ?? undefined,
    avatarUrl: m.avatarUrl ?? undefined
  }))
}
