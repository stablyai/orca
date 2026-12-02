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

const TEAM_LABELS_QUERY = `
  query OrcaLinearTeamLabels($id: String!, $first: Int!, $after: String) {
    team(id: $id) {
      labels(first: $first, after: $after) {
        nodes { id name color isGroup }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
`

const TEAMS_QUERY = `
  query OrcaLinearTeams($first: Int!, $after: String) {
    teams(first: $first, after: $after) {
      nodes { id name key }
      pageInfo { hasNextPage endCursor }
    }
  }
`

export async function fetchAllTeamsForWorkspace(
  entry: LinearClientForWorkspace,
  signal?: AbortSignal
): Promise<LinearTeam[]> {
  const { nodes, hasMore } = await readConnectionPages(
    Infinity,
    async (page) => {
      signal?.throwIfAborted()
      const result = await entry.client.client.rawRequest<
        { teams?: LinearConnection<Pick<LinearTeam, 'id' | 'name' | 'key'>> },
        Record<string, unknown>
      >(TEAMS_QUERY, page)
      return result.data?.teams
    },
    { pageSize: TEAM_PAGE_SIZE }
  )
  if (hasMore) {
    throw new Error('Linear did not return a complete list of teams.')
  }
  return nodes.map((t) => ({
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
  const states = await readTeamConnection<LinearWorkflowState>(
    client,
    teamId,
    TEAM_STATES_QUERY,
    'states',
    signal
  )
  return states.sort((a, b) => a.position - b.position)
}

async function readTeamConnection<T>(
  client: LinearClient,
  teamId: string,
  query: string,
  field: 'states' | 'labels',
  signal?: AbortSignal
): Promise<T[]> {
  const { nodes, hasMore } = await readConnectionPages(
    Infinity,
    async (page) => {
      signal?.throwIfAborted()
      const result = await client.client.rawRequest<
        { team?: Partial<Record<'states' | 'labels', LinearConnection<T>>> | null },
        Record<string, unknown>
      >(query, { id: teamId, ...page })
      if (!result.data?.team) {
        throw new Error('Linear team was not found.')
      }
      return result.data.team[field]
    },
    { pageSize: TEAM_PAGE_SIZE }
  )
  if (hasMore) {
    throw new Error(`Linear did not return a complete list of team ${field}.`)
  }
  return nodes
}

export async function fetchAllTeamLabels(
  client: LinearClient,
  teamId: string,
  signal?: AbortSignal
): Promise<LinearLabel[]> {
  const labels = await readTeamConnection<TeamLabelNode>(
    client,
    teamId,
    TEAM_LABELS_QUERY,
    'labels',
    signal
  )
  return labels.filter((l) => !l.isGroup).map((l) => ({ id: l.id, name: l.name, color: l.color }))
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
