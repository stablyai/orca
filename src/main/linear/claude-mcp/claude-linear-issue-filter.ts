import { claudeLinearError } from '#shared/linear/claude-linear-errors'
import type { LinearIssueAttributeFilter } from '#shared/linear/issue-attribute-filter'
import type { LinearIssue } from '#shared/linear/issue-types'
import { asPlainRecord } from '#shared/validation/plain-record'
import { CLAUDE_LINEAR_PRIORITIES, nestedRecords, text } from './claude-linear-output'
import { retrieveClaudeLinearEntities } from './claude-linear-pages'
import type { ClaudeLinearCall } from './claude-linear-session'

export type ClaudeLinearIssueAttributes = {
  attributeFilter?: LinearIssueAttributeFilter | null
  teamIds?: string[]
}

export type ClaudeLinearIssueFilter = {
  filter: Record<string, unknown>
  keep: (issues: LinearIssue[]) => Promise<LinearIssue[]>
}

/** The server matches statuses by name, so `keep` drops other teams' namesakes by id. Null when nothing can match. */
export async function claudeLinearIssueFilter(
  call: ClaudeLinearCall,
  { attributeFilter, teamIds }: ClaudeLinearIssueAttributes = {}
): Promise<ClaudeLinearIssueFilter | null> {
  const { stateIds = [], priorities = [], labelIds = [], assignee = null } = attributeFilter ?? {}
  const filter: Record<string, unknown> = {}
  if (teamIds?.length) {
    filter.team = { $is: teamIds }
  }
  if (priorities.length > 0) {
    filter.priority = { $is: priorities.map((priority) => CLAUDE_LINEAR_PRIORITIES[priority]) }
  }
  if (labelIds.length > 0) {
    filter.labels = { $any: labelIds }
  }
  if (assignee) {
    filter.assignee = { $is: assignee.kind === 'user' ? assignee.id : 'missing' }
  }
  if (stateIds.length > 0) {
    const states = await retrieveClaudeLinearEntities(call, 'WorkflowState', stateIds, {
      name: true,
      team: true
    })
    const names = new Set<string>()
    const stateTeamIds = new Set<string>()
    for (const state of states) {
      const name = text(state.name)
      const teamId = text(asPlainRecord(state.team)?.id)
      if (!name || !teamId) {
        throw claudeLinearError('linear.claudeFailed')
      }
      names.add(name)
      stateTeamIds.add(teamId)
    }
    if (names.size === 0) {
      return null
    }
    filter.status = { $is: [...names] }
    filter.team ??= { $is: [...stateTeamIds] }
  }

  const teamStateIds = new Map<string, Map<string, string>>()
  const loadTeamStateIds = async (ids: string[]): Promise<void> => {
    const teams = await retrieveClaudeLinearEntities(call, 'Team', ids, {
      issueStates: { select: { name: true } }
    })
    for (const team of teams) {
      teamStateIds.set(
        String(team.id),
        new Map(nestedRecords(team.issueStates).map(({ name, id }) => [String(name), String(id)]))
      )
    }
  }
  return {
    filter,
    keep: async (issues) => {
      const kept = issues.filter(
        (issue) =>
          (!teamIds?.length || teamIds.includes(issue.team.id)) &&
          (labelIds.length === 0 || issue.labelIds.some((id) => labelIds.includes(id)))
      )
      if (stateIds.length === 0) {
        return kept
      }
      const unread = new Set(kept.map(({ team }) => team.id).filter((id) => !teamStateIds.has(id)))
      await loadTeamStateIds([...unread])
      return kept.filter(({ team, state }) => {
        const stateId = teamStateIds.get(team.id)?.get(state.name)
        return !stateId || stateIds.includes(stateId)
      })
    }
  }
}
