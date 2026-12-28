import { buildLinearTeamUrl } from '#shared/linear/links'
import type { LinearIssue } from '#shared/linear/issue-types'
import type {
  LinearCustomViewModel,
  LinearCustomViewSummary,
  LinearProjectDetail,
  LinearProjectMemberSummary,
  LinearProjectSummary
} from '#shared/linear/project-types'
import type {
  LinearCollectionResult,
  LinearLabel,
  LinearMember,
  LinearTeam,
  LinearWorkflowState,
  LinearWorkspace
} from '#shared/linear/workspace-types'
import { asPlainRecord } from '#shared/validation/plain-record'
import {
  hexColor,
  httpsUrl,
  parseClaudeLinearPage,
  priorityNumber,
  nestedRecords,
  stateColor,
  text,
  timestamp
} from './claude-linear-output'
import { readClaudeLinearPages, retrieveClaudeLinearEntities } from './claude-linear-pages'
import {
  readClaudeLinearIssuePages,
  readThroughClaude,
  type ClaudeLinearScope
} from './claude-linear-source'

type Row = Record<string, unknown>

const PERSON = { select: { name: true, displayName: true, avatarUrl: true } }
const PROJECT_FIELDS = {
  name: true,
  url: true,
  color: true,
  icon: true,
  description: true,
  status: true,
  statusType: true,
  health: true,
  priority: true,
  progressRatio: true,
  lead: PERSON,
  teams: true,
  labels: { select: { name: true, color: true } },
  startDate: true,
  targetDate: true,
  createdAt: true,
  updatedAt: true,
  completedAt: true,
  canceledAt: true,
  startedAt: true
}
const PROJECT_DETAIL_FIELDS = {
  ...PROJECT_FIELDS,
  content: true,
  members: PERSON,
  milestones: { select: { name: true, status: true, progressRatio: true, targetDate: true } },
  links: { select: { title: true, url: true } },
  latestUpdate: {
    select: {
      body: true,
      health: true,
      url: true,
      createdAt: true,
      updatedAt: true,
      author: PERSON
    }
  }
}
const VIEW_FIELDS = {
  name: true,
  description: true,
  viewType: true,
  shared: true,
  parent: true,
  url: true,
  createdAt: true,
  updatedAt: true
}
/** Linear's project search returns its best matches only and does not say when there are more. */
const PROJECT_SEARCH_MAX = 10

const ratio = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

function named(row: Row | null | undefined): { id: string; name: string }[] {
  const id = text(row?.id)
  const name = text(row?.name)
  return id && name ? [{ id, name }] : []
}

function parsePerson(value: unknown): LinearProjectMemberSummary[] {
  const row = asPlainRecord(value)
  const id = text(row?.id)
  const displayName = text(row?.displayName) ?? text(row?.name)
  return id && displayName ? [{ id, displayName, avatarUrl: httpsUrl(row?.avatarUrl) }] : []
}

export function parseClaudeLinearProject(
  row: Row,
  workspace: LinearWorkspace
): LinearProjectDetail[] {
  const [project] = named(row)
  if (!project) {
    return []
  }
  const [status] = named(asPlainRecord(row.status))
  const update = asPlainRecord(row.latestUpdate)
  const updateId = text(update?.id)
  return [
    {
      ...project,
      workspaceId: workspace.id,
      workspaceName: workspace.organizationName,
      url: httpsUrl(row.url),
      color: hexColor(row.color),
      icon: text(row.icon),
      description: text(row.description),
      content: text(row.content),
      ...(status ? { status: { ...status, type: text(row.statusType) } } : {}),
      health: text(row.health) ?? null,
      priority: priorityNumber(row.priority),
      priorityLabel: text(row.priority) ?? null,
      lead: parsePerson(row.lead)[0],
      members: nestedRecords(row.members).flatMap(parsePerson),
      teams: nestedRecords(row.teams).flatMap((team) =>
        named(team).map((known) => ({ ...known, key: text(team.key) }))
      ),
      labels: nestedRecords(row.labels).flatMap((label) =>
        named(label).map((known) => ({ ...known, color: hexColor(label.color) }))
      ),
      startDate: text(row.startDate) ?? null,
      targetDate: text(row.targetDate) ?? null,
      createdAt: timestamp(row.createdAt),
      updatedAt: timestamp(row.updatedAt),
      completedAt: timestamp(row.completedAt) ?? null,
      canceledAt: timestamp(row.canceledAt) ?? null,
      startedAt: timestamp(row.startedAt) ?? null,
      progress: ratio(row.progressRatio),
      milestones: nestedRecords(row.milestones).flatMap((milestone) =>
        named(milestone).map((known) => ({
          ...known,
          status: text(milestone.status),
          targetDate: text(milestone.targetDate) ?? null,
          progress: ratio(milestone.progressRatio)
        }))
      ),
      resources: nestedRecords(row.links).flatMap((link) => {
        const id = text(link.id)
        const url = httpsUrl(link.url)
        return id && url ? [{ id, url, title: text(link.title) ?? url }] : []
      }),
      ...(updateId
        ? {
            latestUpdate: {
              id: updateId,
              body: text(update?.body),
              health: text(update?.health) ?? null,
              url: httpsUrl(update?.url),
              createdAt: timestamp(update?.createdAt),
              updatedAt: timestamp(update?.updatedAt),
              user: parsePerson(update?.author)[0]
            }
          }
        : {})
    }
  ]
}

export function parseClaudeLinearView(
  row: Row,
  workspace: LinearWorkspace
): LinearCustomViewSummary[] {
  const [view] = named(row)
  const model = row.viewType === 'Issue' ? 'issue' : row.viewType === 'Project' ? 'project' : null
  if (!view || !model) {
    return []
  }
  const parent = asPlainRecord(row.parent)
  const teamId = parent?.type === 'Team' ? text(parent.id) : undefined
  return [
    {
      ...view,
      model,
      workspaceId: workspace.id,
      workspaceName: workspace.organizationName,
      description: text(row.description),
      url: httpsUrl(row.url),
      shared: row.shared === true,
      ...(teamId ? { team: { id: teamId, name: text(parent?.name), key: text(parent?.key) } } : {}),
      createdAt: timestamp(row.createdAt),
      updatedAt: timestamp(row.updatedAt)
    }
  ]
}

export function listClaudeLinearProjects(
  scope: ClaudeLinearScope,
  query: string | undefined,
  limit: number
): Promise<LinearCollectionResult<LinearProjectSummary>> {
  return readThroughClaude<LinearCollectionResult<LinearProjectSummary>>(
    scope,
    { items: [] },
    async (call, workspace) => {
      const parseRow = (row: Row): LinearProjectSummary[] =>
        parseClaudeLinearProject(row, workspace)
      if (!query) {
        const args = { view: { type: 'All' }, orderBy: 'updatedAt', select: PROJECT_FIELDS }
        return readClaudeLinearPages(call, 'ListProjects', args, 'projects', parseRow, limit)
      }
      const { items, rowCount } = parseClaudeLinearPage(
        await call('SearchEntities', {
          queries: [query.slice(0, 200)],
          entityType: 'Project',
          selectByType: { Project: PROJECT_FIELDS }
        }),
        'results',
        parseRow
      )
      return {
        items: items.slice(0, limit),
        hasMore: rowCount >= PROJECT_SEARCH_MAX || items.length > limit
      }
    }
  )
}

export function getClaudeLinearProject(
  scope: ClaudeLinearScope,
  id: string
): Promise<LinearProjectDetail | null> {
  return readThroughClaude<LinearProjectDetail | null>(scope, null, async (call, workspace) => {
    const rows = await retrieveClaudeLinearEntities(call, 'Project', [id], PROJECT_DETAIL_FIELDS)
    return rows.flatMap((row) => parseClaudeLinearProject(row, workspace))[0] ?? null
  })
}

export function listClaudeLinearViewIssues(
  scope: ClaudeLinearScope,
  view: { type: 'Project'; projectId: string } | { type: 'CustomView'; id: string },
  limit: number
): Promise<LinearCollectionResult<LinearIssue>> {
  return readThroughClaude<LinearCollectionResult<LinearIssue>>(
    scope,
    { items: [] },
    (call, workspace) => readClaudeLinearIssuePages(call, workspace, view, limit)
  )
}

export function listClaudeLinearViewProjects(
  scope: ClaudeLinearScope,
  id: string,
  limit: number
): Promise<LinearCollectionResult<LinearProjectSummary>> {
  return readThroughClaude<LinearCollectionResult<LinearProjectSummary>>(
    scope,
    { items: [] },
    (call, workspace) =>
      readClaudeLinearPages<LinearProjectSummary>(
        call,
        'ListProjects',
        { view: { type: 'CustomView', id }, orderBy: 'updatedAt', select: PROJECT_FIELDS },
        'projects',
        (row) => parseClaudeLinearProject(row, workspace),
        limit
      )
  )
}

export function listClaudeLinearViews(
  scope: ClaudeLinearScope,
  model: LinearCustomViewModel,
  limit: number
): Promise<LinearCollectionResult<LinearCustomViewSummary>> {
  return readThroughClaude<LinearCollectionResult<LinearCustomViewSummary>>(
    scope,
    { items: [] },
    async (call, workspace) => {
      // The server cannot order views, so all are read to find the latest.
      const { items, hasMore } = await readClaudeLinearPages(
        call,
        model === 'project' ? 'ListProjectViews' : 'ListIssueViews',
        { select: VIEW_FIELDS },
        'views',
        (row) => parseClaudeLinearView(row, workspace)
      )
      const latest = items
        .filter((view) => view.model === model)
        .sort((a, b) => Date.parse(b.updatedAt ?? '') - Date.parse(a.updatedAt ?? '') || 0)
      return { items: latest.slice(0, limit), hasMore: hasMore || latest.length > limit }
    }
  )
}

export function getClaudeLinearView(
  scope: ClaudeLinearScope,
  id: string,
  model: LinearCustomViewModel
): Promise<LinearCustomViewSummary | null> {
  return readThroughClaude<LinearCustomViewSummary | null>(scope, null, async (call, workspace) => {
    const rows = await retrieveClaudeLinearEntities(call, 'CustomView', [id], VIEW_FIELDS)
    const [view] = rows.flatMap((row) => parseClaudeLinearView(row, workspace))
    return view?.model === model ? view : null
  })
}

export function listClaudeLinearTeams(scope: ClaudeLinearScope): Promise<LinearTeam[]> {
  return readThroughClaude<LinearTeam[]>(scope, [], async (call, workspace) => {
    const { items } = await readClaudeLinearPages(
      call,
      'ListTeams',
      { select: { name: true, key: true } },
      'teams',
      (row): LinearTeam[] => {
        const key = text(row.key)
        return named(row).flatMap((team) =>
          key
            ? {
                ...team,
                key,
                workspaceId: workspace.id,
                workspaceName: workspace.organizationName,
                readOnly: true as const,
                url:
                  buildLinearTeamUrl({
                    organizationUrlKey: workspace.organizationUrlKey,
                    teamKey: key
                  }) ?? undefined
              }
            : []
        )
      }
    )
    return items.sort((a, b) => a.name.localeCompare(b.name))
  })
}

export function getClaudeLinearTeamStates(
  scope: ClaudeLinearScope,
  teamId: string
): Promise<LinearWorkflowState[]> {
  return readThroughClaude<LinearWorkflowState[]>(scope, [], async (call) => {
    const teams = await retrieveClaudeLinearEntities(call, 'Team', [teamId], {
      issueStates: { select: { name: true, stateType: true, position: true } }
    })
    return teams
      .flatMap((team) => nestedRecords(team.issueStates))
      .flatMap((row) =>
        named(row).map((state) => {
          const type = text(row.stateType) ?? 'backlog'
          return { ...state, type, color: stateColor(type), position: ratio(row.position) ?? 0 }
        })
      )
      .sort((a, b) => a.position - b.position)
  })
}

export function getClaudeLinearTeamLabels(
  scope: ClaudeLinearScope,
  teamId: string
): Promise<LinearLabel[]> {
  return readThroughClaude<LinearLabel[]>(scope, [], async (call) => {
    const { items } = await readClaudeLinearPages(
      call,
      'ListIssueLabels',
      { view: { type: 'Team', team: { id: teamId } }, select: { name: true, color: true } },
      'labels',
      (row) => named(row).map((label) => ({ ...label, color: hexColor(row.color) ?? '#95a2b3' }))
    )
    return items
  })
}

export function getClaudeLinearTeamMembers(
  scope: ClaudeLinearScope,
  teamId: string
): Promise<LinearMember[]> {
  return readThroughClaude<LinearMember[]>(scope, [], async (call) => {
    const { items } = await readClaudeLinearPages(
      call,
      'ListTeamMembers',
      {
        team: { id: teamId },
        select: { name: true, displayName: true, email: true, avatarUrl: true }
      },
      'members',
      (row) =>
        parsePerson(row).map((person) => ({
          ...person,
          name: text(row.name),
          email: text(row.email)
        }))
    )
    return items
  })
}
