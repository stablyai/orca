import type {
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearWorkflowState
} from '../../../shared/linear/workspace-types'
import { buildLinearTeamUrl } from '../../../shared/linear/links'
import { compareLinearWorkflowStates } from '#shared/linear/status-section-order'
import type { LinearClientForWorkspace } from '../accounts/linear-account-client'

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

type TeamStateNode = {
  id: string
  name: string
  type: string
  color: string
  position: number
}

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
  team: {
    states: (variables?: { first?: number }) => Promise<LinearConnectionPage<TeamStateNode>>
  },
  signal?: AbortSignal
): Promise<LinearWorkflowState[]> {
  const states = await team.states({ first: TEAM_PAGE_SIZE })
  while (states.pageInfo.hasNextPage) {
    signal?.throwIfAborted()
    await states.fetchNext()
  }
  return states.nodes
    .map((s) => ({
      id: s.id,
      name: s.name,
      type: s.type,
      color: s.color,
      position: s.position
    }))
    .sort(compareLinearWorkflowStates)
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
