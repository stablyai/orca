import { taskProviderFailure } from '../../shared/work-items/task-provider-failure'
import type {
  JiraCreateIssueArgs,
  JiraCreateIssueResult,
  JiraIssueUpdate,
  JiraMutationResult,
  JiraSite
} from '../../shared/jira/jira-types'
import { acquire, release } from './request-queue'
import { apiBasePath, jiraRequest } from './authenticated-request'
import { clearToken, getClients, isAuthError } from './client'
import { issueUrl, toBodyText, toCustomFieldValue } from './jira-issue-mapping'
import type { JiraRecord } from './jira-record-pages'

/** Cloud uses accountId; Server/DC uses username, stored in mapUser's accountId slot. */
export function userFieldRef(site: JiraSite, id: string | null): JiraRecord {
  return site.authType === 'server' ? { name: id } : { accountId: id }
}

/** User-picker fields require reference objects, including within arrays; Jira treats bare strings as missing. */
function toUserFieldValue(site: JiraSite, value: unknown): unknown {
  if (typeof value === 'string') {
    return userFieldRef(site, value)
  }
  if (Array.isArray(value)) {
    return value.map((member) => (typeof member === 'string' ? userFieldRef(site, member) : member))
  }
  return value
}

/** Shape customFields named by userFieldKeys into user references. */
export async function createIssue(args: JiraCreateIssueArgs): Promise<JiraCreateIssueResult> {
  const entry = (await getClients(args.siteId))[0]
  if (!entry) {
    return taskProviderFailure('jira.notConnected', 'Not connected to Jira.')
  }
  const title = args.title.trim()
  if (!title) {
    return taskProviderFailure('jira.titleRequired', 'Title is required.')
  }
  const descriptionField = entry.site.descriptionField ?? 'description'
  if (args.description?.trim() && Object.hasOwn(args.customFields ?? {}, descriptionField)) {
    return {
      ok: false,
      error: `Pass the issue body or ${descriptionField} in custom fields, not both.`
    }
  }

  await acquire()
  try {
    const fields: JiraRecord = {
      project: { id: args.projectId },
      issuetype: { id: args.issueTypeId },
      summary: title
    }
    if (args.description?.trim()) {
      fields[descriptionField] = await toBodyText(entry.site, args.description.trim())
    }
    const userFieldKeys = new Set(args.userFieldKeys ?? [])
    for (const [fieldKey, value] of Object.entries(args.customFields ?? {})) {
      if (!fieldKey || value === undefined || value === null || value === '') {
        continue
      }
      if (fieldKey === 'description' && typeof value === 'string') {
        fields[fieldKey] = await toBodyText(entry.site, value)
      } else {
        fields[fieldKey] = userFieldKeys.has(fieldKey)
          ? toUserFieldValue(entry.site, value)
          : toCustomFieldValue(entry.site, fieldKey, value)
      }
    }
    const created = await jiraRequest<{ id: string; key: string; self: string }>(
      entry,
      `${apiBasePath(entry.site)}/issue`,
      {
        method: 'POST',
        body: JSON.stringify({ fields })
      }
    )
    return { ok: true, id: created.id, key: created.key, url: issueUrl(entry.site, created.key) }
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('jira.createFailed', 'Failed to create issue.')
  } finally {
    release()
  }
}

export async function updateIssue(
  key: string,
  updates: JiraIssueUpdate,
  siteId?: string | null
): Promise<JiraMutationResult> {
  const entry = (await getClients(siteId))[0]
  if (!entry) {
    return taskProviderFailure('jira.notConnected', 'Not connected to Jira.')
  }
  if (updates.labels && updates.labelOperations) {
    return taskProviderFailure('jira.labelsConflict', 'Pass labels or labelOperations, not both.')
  }
  await acquire()
  try {
    const fields: JiraRecord = {}
    if (updates.title !== undefined) {
      fields.summary = updates.title
    }
    if (updates.labels !== undefined) {
      fields.labels = updates.labels
    }
    if (updates.priorityId !== undefined) {
      fields.priority = updates.priorityId ? { id: updates.priorityId } : null
    }
    const issueBase = `${apiBasePath(entry.site)}/issue/${encodeURIComponent(key)}`
    const labelOperations: ({ add: string } | { remove: string })[] = [
      ...[...new Set(updates.labelOperations?.add ?? [])].map((add) => ({ add })),
      ...[...new Set(updates.labelOperations?.remove ?? [])].map((remove) => ({ remove }))
    ]
    if (Object.keys(fields).length > 0 || labelOperations.length > 0) {
      await jiraRequest(entry, issueBase, {
        method: 'PUT',
        body: JSON.stringify({
          fields,
          ...(labelOperations.length ? { update: { labels: labelOperations } } : {})
        })
      })
    }
    if (updates.assigneeAccountId !== undefined) {
      const assigneeBody = userFieldRef(entry.site, updates.assigneeAccountId)
      await jiraRequest(entry, `${issueBase}/assignee`, {
        method: 'PUT',
        body: JSON.stringify(assigneeBody)
      })
    }
    if (updates.transitionId) {
      const transitionBody: JiraRecord = { transition: { id: updates.transitionId } }
      if (updates.transitionFields && Object.keys(updates.transitionFields).length > 0) {
        transitionBody.fields = updates.transitionFields
      }
      if (updates.transitionComment?.trim()) {
        transitionBody.update = {
          comment: [
            { add: { body: await toBodyText(entry.site, updates.transitionComment.trim()) } }
          ]
        }
      }
      await jiraRequest(entry, `${issueBase}/transitions`, {
        method: 'POST',
        body: JSON.stringify(transitionBody)
      })
    }
    return { ok: true }
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('jira.updateFailed', 'Failed to update issue.')
  } finally {
    release()
  }
}

export async function addIssueComment(
  key: string,
  body: string,
  siteId?: string | null
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const entry = (await getClients(siteId))[0]
  if (!entry) {
    return taskProviderFailure('jira.notConnected', 'Not connected to Jira.')
  }
  await acquire()
  try {
    const comment = await jiraRequest<{ id: string }>(
      entry,
      `${apiBasePath(entry.site)}/issue/${encodeURIComponent(key)}/comment`,
      {
        method: 'POST',
        body: JSON.stringify({ body: await toBodyText(entry.site, body) })
      }
    )
    return { ok: true, id: comment.id }
  } catch (error) {
    if (isAuthError(error)) {
      await clearToken(entry)
      throw error
    }
    return error instanceof Error
      ? { ok: false, error: error.message }
      : taskProviderFailure('jira.commentFailed', 'Failed to add comment.')
  } finally {
    release()
  }
}
