import {
  ProjectIssueTypeFields,
  ProjectIssueTypes,
  ProjectStatusOrder,
  SiteSelection
} from '#shared/rpc-contract/jira/jira-params'
import { defineMethod, notShared } from '../../../core'

/** A site's projects, and the issue types, fields and statuses each one has. */
export const JIRA_PROJECT_METHODS = [
  defineMethod({
    name: 'jira.listProjects',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: SiteSelection,
    handler: async (params, { runtime }) => runtime.jiraListProjects(params?.siteId, params?.strict)
  }),
  defineMethod({
    name: 'jira.listIssueTypes',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectIssueTypes,
    handler: async (params, { runtime }) =>
      runtime.jiraListIssueTypes(params.projectIdOrKey.trim(), params.siteId, params.strict)
  }),
  defineMethod({
    name: 'jira.listCreateFields',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectIssueTypeFields,
    handler: async (params, { runtime }) =>
      runtime.jiraListCreateFields(
        params.projectIdOrKey.trim(),
        params.issueTypeId.trim(),
        params.siteId,
        params.strict
      )
  }),
  defineMethod({
    name: 'jira.getProjectStatusOrder',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: ProjectStatusOrder,
    handler: async (params, { runtime }) =>
      runtime.jiraGetProjectStatusOrder(params.projectKey.trim(), params.siteId)
  })
]
