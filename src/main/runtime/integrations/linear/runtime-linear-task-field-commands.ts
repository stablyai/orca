import { LinearWriteFailure } from '../../../linear/issues/linear-issue-write-support'
import { linearError } from '../../../linear/issues/context/linear-access-errors'
import { runLinearWriteAction } from './runtime-linear-write-action'
import type { getIssueByUuidForAgent as getLinearIssueByUuidForAgent } from '../../../linear/issues/linear-issue-lookups'
import { sameStringSet } from './linear-label-id-equality'
import type { LinearIssueTaskUpdateRequest } from '../../../../shared/linear/agent-access'
import type {
  LinearIssueTaskUpdateResult,
  LinearIssueSummary
} from '../../../../shared/linear/agent-result-types'
import { updateIssueForAgent as updateLinearIssueForAgent } from '../../../linear/issues/linear-issue-mutations'
import { linearWriteIssueRef } from './linear-write-results'
import { resolveLinearLabelsForIssue } from './linear-label-resolution'
import { getLinearViewerForWrite } from './linear-assignee-resolution'
import { RuntimeLinearCommandBase } from './runtime-linear-command-base'

export class RuntimeLinearTaskFieldCommands extends RuntimeLinearCommandBase {
  async linearIssueUpdateTask(
    params: LinearIssueTaskUpdateRequest,
    cancellation?: AbortSignal
  ): Promise<LinearIssueTaskUpdateResult> {
    const {
      owner: { target, current, alreadySet },
      result: finalRecord
    } = await runLinearWriteAction(
      async (signal) => {
        const target = await this.resolveLinearAgentWriteTarget(params, signal)
        const current = await this.readLinearAgentIssueWriteRecord(
          target.issue.id,
          target.workspaceId,
          signal
        )
        const update = await buildLinearTaskUpdate(params, current, target.workspaceId, signal)
        if (!update) {
          throw linearError('linear_write_failed', 'No Linear task field update was requested.')
        }
        const alreadySet = linearTaskFieldAlreadySet(params.operation, current, update)
        return { target, current, update, alreadySet }
      },
      async ({ target, current, update, alreadySet }, options) => {
        if (alreadySet) {
          return current
        }
        const updated = await updateLinearIssueForAgent(
          target.issue.id,
          update.fields,
          target.workspaceId,
          options
        )
        if (!linearTaskFieldAlreadySet(params.operation, updated, update)) {
          throw new LinearWriteFailure(
            'unconfirmed',
            'Linear task field update could not be confirmed.'
          )
        }
        return updated
      },
      ({ target }, cause) =>
        linearError(
          'linear_write_unconfirmed',
          'Linear may have applied the task update, but Orca could not confirm it.',
          {
            nextSteps: [
              `Run \`orca linear issue ${target.issue.identifier} --workspace ${target.workspaceId} --json\` and check the updated field before retrying.`
            ],
            ...(cause ? { cause } : {})
          }
        ),
      cancellation
    )
    void this.notifyLinearLinkedIssueUpdated(target.workspaceId, target.issue.identifier)
    return linearTaskUpdateResult(
      params.operation,
      target.issue,
      target.workspaceId,
      current,
      finalRecord,
      alreadySet
    )
  }
}

async function buildLinearTaskUpdate(
  params: LinearIssueTaskUpdateRequest,
  current: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  workspaceId: string,
  signal?: AbortSignal
): Promise<{
  fields: {
    assigneeId?: string | null
    priority?: number
    estimate?: number | null
    dueDate?: string | null
    labelIds?: string[]
  }
  labels?: { id: string; name: string }[]
} | null> {
  signal?.throwIfAborted()
  if (params.operation === 'assignee') {
    const assigneeId = params.assigneeMe
      ? (await getLinearViewerForWrite(workspaceId, signal)).id
      : params.assigneeId
    if (assigneeId === undefined) {
      throw linearError('linear_invalid_assignee', 'Pass --me, --to-id, or clear assignee.')
    }
    return { fields: { assigneeId } }
  }
  if (params.operation === 'priority') {
    if (params.priority === undefined) {
      throw linearError('linear_write_failed', 'Missing priority value.')
    }
    return { fields: { priority: params.priority } }
  }
  if (params.operation === 'estimate') {
    if (params.estimate === undefined) {
      throw linearError('linear_write_failed', 'Missing estimate value.')
    }
    return { fields: { estimate: params.estimate } }
  }
  if (params.operation === 'dueDate') {
    if (params.dueDate === undefined) {
      throw linearError('linear_write_failed', 'Missing due date value.')
    }
    return { fields: { dueDate: params.dueDate } }
  }
  if (params.operation === 'labels') {
    const mode = params.labelMode
    const inputs = params.labels ?? []
    if (!mode || inputs.length === 0) {
      throw linearError('linear_invalid_label', 'Pass at least one --label.')
    }
    const labels = await resolveLinearLabelsForIssue(current, inputs, workspaceId, signal)
    const requestedIds = labels.map((label) => label.id)
    const existingIds = current.labelIds ?? current.labels?.map((label) => label.id) ?? []
    const nextIds =
      mode === 'set'
        ? requestedIds
        : mode === 'add'
          ? Array.from(new Set([...existingIds, ...requestedIds]))
          : existingIds.filter((id) => !requestedIds.includes(id))
    return {
      fields: { labelIds: nextIds },
      labels: labelsForIds(nextIds, [...(current.labels ?? []), ...labels])
    }
  }
  return null
}

function linearTaskFieldAlreadySet(
  operation: LinearIssueTaskUpdateRequest['operation'],
  record: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  update: {
    fields: {
      assigneeId?: string | null
      priority?: number
      estimate?: number | null
      dueDate?: string | null
      labelIds?: string[]
    }
  }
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
    return sameStringSet(recordLabelIds, update.fields.labelIds ?? [])
  }
  return false
}

function linearTaskUpdateResult(
  operation: LinearIssueTaskUpdateRequest['operation'],
  issue: LinearIssueSummary,
  workspaceId: string,
  previous: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  current: NonNullable<Awaited<ReturnType<typeof getLinearIssueByUuidForAgent>>>,
  alreadySet: boolean
): LinearIssueTaskUpdateResult {
  return {
    issue: linearWriteIssueRef(issue),
    operation,
    previous: linearTaskResultFields(previous),
    current: linearTaskResultFields(current),
    meta: { workspaceId, alreadySet }
  }
}

function linearTaskResultFields(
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

function labelsForIds(
  ids: string[],
  labels: { id?: string | null; name?: string | null; color?: string | null }[]
): { id: string; name: string; color?: string | null }[] {
  return ids.map((id) => {
    const label = labels.find((candidate) => candidate.id === id)
    return { id, name: label?.name ?? id, ...(label?.color ? { color: label.color } : {}) }
  })
}
