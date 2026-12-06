import type { LinearIssue } from '../../../../../../shared/linear/issue-types'
import type {
  LinearOrderBy,
  LinearGroupBy
} from '../../../../../../shared/linear/issue-view-resume-state'
import type { LinearWorkflowState } from '../../../../../../shared/linear/workspace-types'
import { getLinearPriorityLabel } from '../../task-page-localized-options'
import { translate } from '../../../../i18n/i18n'
import { compareNumericLocaleText } from '../../../../../../shared/i18n/locale-text-collators'
import type { Translate } from '../../../../i18n/use-translate'

export type LinearStagePreset = 'all' | 'active' | 'backlog'

export function matchesLinearStagePreset(
  stateType: string | undefined,
  preset: LinearStagePreset
): boolean {
  if (preset === 'all') {
    return true
  }
  const normalized = (stateType ?? '').toLowerCase()
  if (preset === 'active') {
    return normalized === 'unstarted' || normalized === 'started'
  }
  return normalized === 'backlog' || normalized === 'triage'
}

export type LinearGroupSection = {
  key: string
  label: string
  issues: LinearIssue[]
  state?: LinearIssue['state']
  stateId?: string
  stateTeamIds?: string[]
  priority?: number
  teamId?: string
  assigneeId?: string
}

const WORKFLOW_STAGE_ORDER: Record<string, number> = {
  triage: 0,
  backlog: 1,
  unstarted: 2,
  started: 3,
  completed: 4,
  canceled: 5,
  cancelled: 5
}

const SEED_EMPTY_STAGE_TYPES = new Set([
  'triage',
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
  'cancelled'
])

export function getLinearWorkflowStageRank(type?: string | null): number {
  const normalized = (type ?? '').toLowerCase()
  return WORKFLOW_STAGE_ORDER[normalized] ?? 3
}

export function getLinearPriorityRank(priority: number): number {
  return priority === 0 ? 5 : priority
}

export function compareLinearIssues(
  a: LinearIssue,
  b: LinearIssue,
  orderBy: LinearOrderBy
): number {
  if (orderBy === 'updated') {
    return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  }
  if (orderBy === 'identifier') {
    return compareNumericLocaleText(a.identifier, b.identifier)
  }
  const priorityDelta = getLinearPriorityRank(a.priority) - getLinearPriorityRank(b.priority)
  if (priorityDelta !== 0) {
    return priorityDelta
  }
  return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
}

export function getLinearIssueGroup(
  issue: LinearIssue,
  groupBy: LinearGroupBy,
  t: Translate = translate
): {
  key: string
  label: string
  state?: LinearIssue['state']
  priority?: number
  teamId?: string
  assigneeId?: string
} {
  if (groupBy === 'status') {
    return {
      key: `status:${issue.state.type.toLowerCase()}:${issue.state.name}`,
      label: issue.state.name,
      state: issue.state
    }
  }
  if (groupBy === 'assignee') {
    return {
      key: `assignee:${issue.assignee?.id ?? 'unassigned'}`,
      label:
        issue.assignee?.displayName ?? t('auto.components.TaskPage.groupUnassigned', 'Unassigned'),
      assigneeId: issue.assignee?.id
    }
  }
  if (groupBy === 'priority') {
    return {
      key: `priority:${issue.priority}`,
      label: getLinearPriorityLabel(issue.priority),
      priority: issue.priority
    }
  }
  if (groupBy === 'team') {
    return {
      key: `team:${issue.team.id}`,
      label: issue.team.name,
      teamId: issue.team.id
    }
  }
  return {
    key: 'all',
    label: t('auto.components.TaskPage.dfc0c79bd8', 'Issues')
  }
}

export function groupLinearIssues(
  issues: LinearIssue[],
  groupBy: LinearGroupBy,
  orderBy: LinearOrderBy,
  t: Translate = translate,
  knownStates?: readonly LinearWorkflowState[]
): LinearGroupSection[] {
  const sorted = [...issues].sort((a, b) => compareLinearIssues(a, b, orderBy))
  if (groupBy === 'none') {
    return [
      {
        key: 'all',
        label: t('auto.components.TaskPage.dfc0c79bd8', 'Issues'),
        issues: sorted
      }
    ]
  }
  const sections = new Map<string, LinearGroupSection>()

  if (groupBy === 'status' && knownStates && knownStates.length > 0) {
    const orderedKnown = [...knownStates].sort(
      (a, b) => getLinearWorkflowStageRank(a.type) - getLinearWorkflowStageRank(b.type)
    )
    for (const state of orderedKnown) {
      const normalizedType = state.type.toLowerCase()
      if (!SEED_EMPTY_STAGE_TYPES.has(normalizedType)) {
        continue
      }
      const key = `status:${normalizedType}:${state.name}`
      if (!sections.has(key)) {
        sections.set(key, {
          key,
          label: state.name,
          issues: [],
          state: { name: state.name, type: state.type, color: state.color },
          stateId: state.id
        })
      }
    }
  }

  const stateIdByStageAndName = new Map<string, string>()
  if (knownStates) {
    for (const s of knownStates) {
      const k = `${s.type.toLowerCase()}:${s.name}`
      if (!stateIdByStageAndName.has(k)) {
        stateIdByStageAndName.set(k, s.id)
      }
    }
  }

  for (const issue of sorted) {
    const group = getLinearIssueGroup(issue, groupBy, t)
    const section = sections.get(group.key)
    if (section) {
      section.issues.push(issue)
      if (!section.state && group.state) {
        section.state = group.state
      }
      if (groupBy === 'status' && issue.team?.id) {
        section.stateTeamIds ??= []
        if (!section.stateTeamIds.includes(issue.team.id)) {
          section.stateTeamIds.push(issue.team.id)
        }
      }
    } else {
      sections.set(group.key, {
        key: group.key,
        label: group.label,
        issues: [issue],
        state: group.state,
        stateId: group.state
          ? stateIdByStageAndName.get(`${group.state.type.toLowerCase()}:${group.state.name}`)
          : undefined,
        stateTeamIds: groupBy === 'status' && issue.team?.id ? [issue.team.id] : undefined,
        priority: group.priority,
        teamId: group.teamId,
        assigneeId: group.assigneeId
      })
    }
  }

  const result = [...sections.values()]
  if (groupBy === 'status') {
    result.sort((a, b) => {
      const rankDelta =
        getLinearWorkflowStageRank(a.state?.type) - getLinearWorkflowStageRank(b.state?.type)
      if (rankDelta !== 0) {
        return rankDelta
      }
      return 0
    })
  } else if (groupBy === 'priority') {
    result.sort(
      (a, b) => getLinearPriorityRank(a.priority ?? 0) - getLinearPriorityRank(b.priority ?? 0)
    )
  }

  return result
}
