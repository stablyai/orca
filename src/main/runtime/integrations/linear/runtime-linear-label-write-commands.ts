import type { LinearAgentIssueUpdate } from '../../../linear/issues/linear-issue-mutations'
import type { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import type { LinearIssueTaskUpdateRequest } from '../../../../shared/linear/agent-access'
import type {
  LinearIssueTaskUpdateResult,
  LinearIssueSummary
} from '../../../../shared/linear/agent-result-types'
import { getTeamLabelsOrThrow as getLinearTeamLabelsOrThrow } from '../../../linear/teams/linear-team-queries'
import { sameStringSet } from './linear-label-id-equality'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import { RuntimeLinearProjectWriteCommands } from './runtime-linear-project-write-commands'

export class RuntimeLinearLabelWriteCommands extends RuntimeLinearProjectWriteCommands {
  public async resolveLinearLabelsForIssue(
    issue: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
    inputs: string[],
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<{ id: string; name: string }[]> {
    signal?.throwIfAborted()
    const labels = await this.getLinearTeamLabelsForWrite(issue.team.id, workspaceId, signal)
    const resolved = inputs.map((input) => {
      const normalized = input.toLowerCase()
      const idMatch = labels.find((label) => label.id.toLowerCase() === normalized)
      if (idMatch) {
        return { id: idMatch.id, name: idMatch.name }
      }
      const nameMatches = labels.filter((label) => label.name.toLowerCase() === normalized)
      if (nameMatches.length === 1) {
        return { id: nameMatches[0].id, name: nameMatches[0].name }
      }
      throw linearError(
        'linear_invalid_label',
        nameMatches.length === 0
          ? `No label exactly matched "${input}".`
          : `Multiple labels exactly matched "${input}".`,
        {
          labels: labels.map((label) => ({ id: label.id, name: label.name })),
          nextSteps: ['Run `orca linear team labels --team <key-or-id> --json` and retry by id.']
        }
      )
    })
    return Array.from(new Map(resolved.map((label) => [label.id, label])).values())
  }

  public async resolveLinearLabelsForTeam(
    teamId: string,
    inputs: string[],
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<{ id: string; name: string }[]> {
    signal?.throwIfAborted()
    const labels = await this.getLinearTeamLabelsForWrite(teamId, workspaceId, signal)
    const resolved = inputs.map((input) => {
      const normalized = input.toLowerCase()
      const idMatch = labels.find((label) => label.id.toLowerCase() === normalized)
      if (idMatch) {
        return { id: idMatch.id, name: idMatch.name }
      }
      const nameMatches = labels.filter((label) => label.name.toLowerCase() === normalized)
      if (nameMatches.length === 1) {
        return { id: nameMatches[0].id, name: nameMatches[0].name }
      }
      throw linearError(
        'linear_invalid_label',
        nameMatches.length === 0
          ? `No label exactly matched "${input}".`
          : `Multiple labels exactly matched "${input}".`,
        { labels: labels.map((label) => ({ id: label.id, name: label.name })) }
      )
    })
    return Array.from(new Map(resolved.map((label) => [label.id, label])).values())
  }

  public linearTaskFieldAlreadySet(
    operation: LinearIssueTaskUpdateRequest['operation'],
    record: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
    update: { fields: LinearAgentIssueUpdate }
  ): boolean {
    if (operation === 'assignee') {
      return (record.assignee?.id ?? null) === update.fields.assigneeId
    }
    if (operation === 'priority') {
      return record.priority === update.fields.priority
    }
    if (operation === 'estimate') {
      return (record.estimate ?? null) === update.fields.estimate
    }
    if (operation === 'dueDate') {
      return (record.dueDate ?? null) === update.fields.dueDate
    }
    if (operation === 'labels') {
      const recordLabelIds = record.labelIds ?? record.labels?.map((label) => label.id) ?? []
      const { addedLabelIds, removedLabelIds, labelIds } = update.fields
      if (addedLabelIds || removedLabelIds) {
        const existingIds = new Set(recordLabelIds)
        return addedLabelIds
          ? addedLabelIds.every((id) => existingIds.has(id))
          : removedLabelIds?.every((id) => !existingIds.has(id)) === true
      }
      return sameStringSet(recordLabelIds, labelIds ?? [])
    }
    return false
  }

  public linearTaskUpdateResult(
    operation: LinearIssueTaskUpdateRequest['operation'],
    issue: LinearIssueSummary,
    workspaceId: string,
    previous: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
    current: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
    alreadySet: boolean
  ): LinearIssueTaskUpdateResult {
    return {
      issue: this.linearWriteIssueRef(issue),
      operation,
      previous: this.linearTaskResultFields(previous),
      current: this.linearTaskResultFields(current),
      meta: { workspaceId, alreadySet }
    }
  }

  public linearTaskResultFields(
    record: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>
  ): LinearIssueTaskUpdateResult['current'] {
    return {
      assignee: record.assignee ?? null,
      priority: record.priority ?? null,
      estimate: record.estimate ?? null,
      dueDate: record.dueDate ?? null,
      labels: record.labels ?? []
    }
  }
  public async getLinearTeamLabelsForWrite(
    teamId: string,
    workspaceId: string,
    signal?: AbortSignal
  ): Promise<Awaited<ReturnType<typeof getLinearTeamLabelsOrThrow>>> {
    signal?.throwIfAborted()
    try {
      return await getLinearTeamLabelsOrThrow(teamId, workspaceId, signal)
    } catch (error) {
      throw this.mapLinearReadFailure(error)
    }
  }
}
