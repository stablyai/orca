import { taskProviderFailure } from '../../shared/work-items/task-provider-failure'
import { buildJiraCreateTextAdf } from '#shared/jira/jira-create-adf'
import type {
  JiraCreateIssueArgs,
  JiraCreateIssueResult,
  JiraAgentIssueUpdate,
  JiraMutationResult,
  JiraSite
} from '../../shared/jira/jira-types'
import { acquire, release } from './request-queue'
import { apiBasePath, jiraRequest } from './authenticated-request'
import { clearToken, getClients, isAuthError } from './client'
import { issueUrl, toBodyText, toCustomFieldValue } from './jira-issue-mapping'
import { asRecord, asString, asStringArray, type JiraRecord } from './jira-record-pages'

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

  await acquire()
  try {
    const fields: JiraRecord = {
      project: { id: args.projectId },
      issuetype: { id: args.issueTypeId },
      summary: title
    }
    if (args.description?.trim()) {
      fields.description = await toBodyText(entry.site, args.description.trim())
    }
    const userFieldKeys = new Set(args.userFieldKeys ?? [])
    for (const [fieldKey, value] of Object.entries(args.customFields ?? {})) {
      if (!fieldKey || value === undefined || value === null || value === '') {
        continue
      }
      fields[fieldKey] = userFieldKeys.has(fieldKey)
        ? toUserFieldValue(entry.site, value)
        : toCustomFieldValue(entry.site, fieldKey, value)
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

/** Resolve against this issue's edit screen. A field available on creation may not be editable. */
function customTextFieldUpdate(
  site: JiraSite,
  editable: unknown,
  { field, value }: NonNullable<JiraAgentIssueUpdate['customTextField']>
): JiraRecord {
  const customFieldId = /^customfield_\d+$/
  const byId = customFieldId.test(field)
  const name = field.toLowerCase()
  const matches = Object.entries(asRecord(editable)).filter(([id, metadata]) =>
    byId ? id === field : asString(asRecord(metadata).name).toLowerCase() === name
  )
  if (matches.length !== 1) {
    throw new Error(
      matches.length
        ? 'More than one editable Jira field has that name. Use the customfield_ ID.'
        : 'No matching field is editable on this Jira issue.'
    )
  }
  const [id, raw] = matches[0]
  const metadata = asRecord(raw)
  if (!asStringArray(metadata.operations).includes('set')) {
    throw new Error('Jira does not allow setting this field on this issue.')
  }
  // Other fields, such as URLs and pickers, can also advertise a string schema.
  const custom = asRecord(metadata.schema).custom
  const multiline = custom === 'com.atlassian.jira.plugin.system.customfieldtypes:textarea'
  if (
    !customFieldId.test(id) ||
    (!multiline && custom !== 'com.atlassian.jira.plugin.system.customfieldtypes:textfield')
  ) {
    throw new Error('Choose a single-line or multiline Jira custom text field.')
  }
  if (!multiline && /[\r\n]/.test(value)) {
    throw new Error('This Jira field only accepts a single line of text.')
  }
  return { [id]: multiline && site.authType !== 'server' ? buildJiraCreateTextAdf(value) : value }
}

export async function updateIssue(
  key: string,
  updates: JiraAgentIssueUpdate,
  siteId?: string | null
): Promise<JiraMutationResult> {
  if (updates.customTextField && (!siteId?.trim() || siteId === 'all')) {
    return { ok: false, error: 'Choose a single Jira site to update a custom text field.' }
  }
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
    if (updates.customTextField) {
      const edit = await jiraRequest<{ fields?: unknown } | null>(entry, `${issueBase}/editmeta`)
      Object.assign(
        fields,
        customTextFieldUpdate(entry.site, edit?.fields, updates.customTextField)
      )
    }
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
