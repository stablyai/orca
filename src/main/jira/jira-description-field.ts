import { isJiraDescriptionField } from '../../shared/jira/jira-description-field'
import { apiBasePath, jiraRequest, type JiraClientForSite } from './authenticated-request'
import { asRecord } from './jira-record-pages'
import { acquire, release } from './request-queue'

export async function verifyJiraDescriptionField(
  entry: JiraClientForSite,
  descriptionField: string
): Promise<void> {
  if (!isJiraDescriptionField(descriptionField)) {
    throw new Error('Use description or a Jira custom field ID such as customfield_22102.')
  }
  if (descriptionField === 'description') {
    return
  }
  await acquire()
  try {
    const fields = await jiraRequest<unknown>(entry, `${apiBasePath(entry.site)}/field`)
    const field = Array.isArray(fields)
      ? fields.map(asRecord).find((field) => field.id === descriptionField)
      : undefined
    const schema = asRecord(field?.schema)
    if (
      schema.type !== 'string' ||
      schema.custom !== 'com.atlassian.jira.plugin.system.customfieldtypes:textarea'
    ) {
      throw new Error(`Jira did not return ${descriptionField} as a multi-line text field.`)
    }
  } finally {
    release()
  }
}
