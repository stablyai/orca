import { taskProviderFailure } from '../../../shared/work-items/task-provider-failure'
import type { LinearClient } from '../requests/linear-sdk'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { LinearIssueUpdate } from '../../../shared/work-items/issue-mutation-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { mergeDescriptionEdit } from '../../github/work-items/description-merge'
import { acquire, release } from '../requests/linear-request-concurrency'
import { clearToken } from '../accounts/linear-token-store'
import {
  getClients,
  isAuthError,
  type LinearClientForWorkspace
} from '../accounts/linear-account-client'
import {
  ISSUE_BY_UUID_QUERY,
  type LinearIssueByUuidResponse,
  type LinearRawVariables
} from './linear-issue-query-documents'
import {
  LinearWriteFailure,
  confirmLinearWrite,
  mapRawIssueWriteRecord,
  runLinearWrite,
  type LinearIssueWriteRecord
} from './linear-issue-write-support'

export async function createIssue(
  teamId: string,
  title: string,
  description?: string,
  workspaceId?: string | null,
  options?: {
    id?: string
    parentId?: string
    projectId?: string | null
    stateId?: string
    priority?: number
    estimate?: number | null
    dueDate?: string | null
    assigneeId?: string | null
    labelIds?: string[]
  }
): Promise<
  | { ok: true; id: string; identifier: string; title: string; url: string }
  | { ok: false; error: string }
> {
  const entry = (await getClients(workspaceId))[0]
  if (!entry) {
    return taskProviderFailure('linear.notConnected', 'Not connected to Linear')
  }

  await acquire()
  try {
    const result = await entry.client.createIssue({
      ...(options?.id ? { id: options.id } : {}),
      teamId,
      title,
      ...(description ? { description } : {}),
      ...(options?.parentId ? { parentId: options.parentId } : {}),
      ...(options?.projectId ? { projectId: options.projectId } : {}),
      ...(options?.stateId ? { stateId: options.stateId } : {}),
      ...(options?.priority !== undefined ? { priority: options.priority } : {}),
      ...(options?.estimate !== undefined ? { estimate: options.estimate } : {}),
      ...(options?.dueDate !== undefined ? { dueDate: options.dueDate } : {}),
      ...(options?.assigneeId ? { assigneeId: options.assigneeId } : {}),
      ...(options?.labelIds ? { labelIds: options.labelIds } : {})
    })
    if (!result.success) {
      return taskProviderFailure('linear.createFailed', 'Linear create failed')
    }
    const issue = await result.issue
    if (!issue) {
      return taskProviderFailure(
        'linear.createdButUnavailable',
        'Issue was created but could not be retrieved'
      )
    }
    return {
      ok: true,
      id: issue.id,
      identifier: issue.identifier,
      title: issue.title,
      url: issue.url
    }
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw error
    }
    const message = errorMessage(error)
    return { ok: false, error: message }
  } finally {
    release()
  }
}

export async function createIssueForAgent(
  teamId: string,
  title: string,
  description: string | undefined,
  workspaceId: string,
  options: {
    id: string
    parentId?: string | null
    projectId?: string | null
    stateId?: string
    assigneeId?: string | null
    priority?: number
    estimate?: number | null
    dueDate?: string | null
    labelIds?: string[]
    signal?: AbortSignal
    beforeInvoke?: () => void
  }
): Promise<LinearIssueWriteRecord> {
  const entry = (await getClients(workspaceId))[0]
  if (!entry) {
    throw new LinearWriteFailure('failed', 'Not connected to Linear')
  }

  return runLinearWrite(
    entry,
    options.signal,
    async (client) => {
      const result = await client.createIssue({
        id: options.id,
        teamId,
        title,
        ...(description ? { description } : {}),
        ...(options.parentId ? { parentId: options.parentId } : {}),
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.stateId ? { stateId: options.stateId } : {}),
        ...(options.assigneeId !== undefined ? { assigneeId: options.assigneeId } : {}),
        ...(options.priority !== undefined ? { priority: options.priority } : {}),
        ...(options.estimate !== undefined ? { estimate: options.estimate } : {}),
        ...(options.dueDate !== undefined ? { dueDate: options.dueDate } : {}),
        ...(options.labelIds !== undefined ? { labelIds: options.labelIds } : {})
      })
      if (!result.success) {
        throw new LinearWriteFailure('failed', 'Linear create failed')
      }
      options.signal?.throwIfAborted()
      const issue = await confirmLinearWrite(
        'Issue was created but could not be retrieved',
        async () => result.issue
      )
      if (!issue?.id) {
        throw new LinearWriteFailure('unconfirmed', 'Issue was created but could not be retrieved')
      }
      return confirmLinearWrite('Issue was created but could not be retrieved', () =>
        getCreatedIssueRecord(issue.id, client, options.signal)
      )
    },
    options.beforeInvoke
  )
}

async function getCreatedIssueRecord(
  issueId: string,
  client: LinearClient,
  signal?: AbortSignal
): Promise<LinearIssueWriteRecord> {
  signal?.throwIfAborted()
  const result = await client.client.rawRequest<LinearIssueByUuidResponse, LinearRawVariables>(
    ISSUE_BY_UUID_QUERY,
    { id: issueId }
  )
  const record = result.data?.issue ?? null
  if (!record) {
    throw new LinearWriteFailure('unconfirmed', 'Issue was created but could not be retrieved')
  }
  return mapRawIssueWriteRecord(record)
}

function linearLabelChange({
  labelIds,
  addedLabelIds,
  removedLabelIds
}: LinearIssueUpdate): Pick<LinearIssueUpdate, 'labelIds' | 'addedLabelIds' | 'removedLabelIds'> {
  // labelIds replaces the full set and Linear refuses it beside added/removed ids, which keep concurrent edits.
  return addedLabelIds?.length || removedLabelIds?.length
    ? { addedLabelIds, removedLabelIds }
    : { labelIds }
}

// One read-merge-write per issue at a time, so a save cannot overwrite the one before it.
const descriptionSaves = new Map<string, Promise<void>>()

/** The text to save for an edit that started from `baseBody`, with what others wrote since. */
async function mergeIntoCurrentDescription(
  { client }: LinearClient,
  id: string,
  edit: { body: string; baseBody: string; unconfirmedBodies?: string[] }
): Promise<string> {
  const { data } = await client.rawRequest<LinearIssueByUuidResponse, LinearRawVariables>(
    ISSUE_BY_UUID_QUERY,
    { id }
  )
  const current = data?.issue?.description ?? ''
  const { body, baseBody } = edit
  // Text too different to merge is saved as typed; a refused save would drop the edit.
  return (
    (await mergeDescriptionEdit(edit, current)) ??
    // Unsure whether an earlier save landed: a repeated line is better than losing what others wrote.
    (await mergeDescriptionEdit({ body, baseBody }, current)) ??
    body
  )
}

export async function updateIssue(
  id: string,
  updates: LinearIssueUpdate,
  workspaceId?: string | null
): Promise<{ ok: true } | { ok: false; error: string }> {
  const entry = (await getClients(workspaceId))[0]
  if (!entry) {
    return taskProviderFailure('linear.notConnected', 'Not connected to Linear')
  }
  const save = () => saveIssueUpdate(entry, id, updates)
  return updates.description === undefined
    ? save()
    : runKeyedSerializedOperation(descriptionSaves, `${entry.workspace.id}:${id}`, save)
}

async function saveIssueUpdate(
  entry: LinearClientForWorkspace,
  id: string,
  updates: LinearIssueUpdate
): Promise<{ ok: true } | { ok: false; error: string }> {
  await acquire()
  try {
    const payload: Record<string, unknown> = {}
    if (updates.stateId !== undefined) {
      payload.stateId = updates.stateId
    }
    if (updates.title !== undefined) {
      payload.title = updates.title
    }
    const {
      description: body,
      baseDescription: baseBody,
      unconfirmedDescriptions: unconfirmedBodies
    } = updates
    if (body !== undefined) {
      payload.description =
        baseBody === undefined
          ? body
          : await mergeIntoCurrentDescription(entry.client, id, {
              body,
              baseBody,
              unconfirmedBodies
            })
    }
    if (updates.assigneeId !== undefined) {
      payload.assigneeId = updates.assigneeId
    }
    if (updates.estimate !== undefined) {
      payload.estimate = updates.estimate
    }
    if (updates.priority !== undefined) {
      payload.priority = updates.priority
    }
    if (updates.dueDate !== undefined) {
      payload.dueDate = updates.dueDate
    }
    Object.assign(payload, linearLabelChange(updates))
    if (updates.projectId !== undefined) {
      payload.projectId = updates.projectId
    }
    if (updates.parentId !== undefined) {
      payload.parentId = updates.parentId
    }

    const result = await entry.client.updateIssue(id, payload)
    if (!result.success) {
      return taskProviderFailure('linear.updateFailed', 'Linear update failed')
    }
    return { ok: true }
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry.workspace.id)
      throw error
    }
    const message = errorMessage(error)
    return { ok: false, error: message }
  } finally {
    release()
  }
}

export async function updateIssueForAgent(
  id: string,
  updates: LinearIssueUpdate,
  workspaceId: string,
  options: { signal?: AbortSignal; beforeInvoke?: () => void } = {}
): Promise<LinearIssueWriteRecord> {
  const entry = (await getClients(workspaceId))[0]
  if (!entry) {
    throw new LinearWriteFailure('failed', 'Not connected to Linear')
  }

  return runLinearWrite(
    entry,
    options.signal,
    async (client) => {
      const payload: Record<string, unknown> = {}
      if (updates.stateId !== undefined) {
        payload.stateId = updates.stateId
      }
      if (updates.title !== undefined) {
        payload.title = updates.title
      }
      if (updates.description !== undefined) {
        payload.description = updates.description
      }
      if (updates.assigneeId !== undefined) {
        payload.assigneeId = updates.assigneeId
      }
      if (updates.priority !== undefined) {
        payload.priority = updates.priority
      }
      if (updates.estimate !== undefined) {
        payload.estimate = updates.estimate
      }
      if (updates.dueDate !== undefined) {
        payload.dueDate = updates.dueDate
      }
      Object.assign(payload, linearLabelChange(updates))
      if (updates.projectId !== undefined) {
        payload.projectId = updates.projectId
      }
      if (updates.parentId !== undefined) {
        payload.parentId = updates.parentId
      }
      const result = await client.updateIssue(id, payload)
      if (!result.success) {
        throw new LinearWriteFailure('failed', 'Linear update failed')
      }
      return confirmLinearWrite('Issue was updated but could not be retrieved', () =>
        getCreatedIssueRecord(id, client, options.signal)
      )
    },
    options.beforeInvoke
  )
}
