/** A scope-mismatch error from jira-api-error.ts: its host and path are one unbroken token. */
export const JIRA_SCOPE_ERROR =
  "Jira rejected this request's API token scopes at api.atlassian.com/ex/jira/0f3c6d2e-8a41-4b7e-9c55-2d1e7a9b4f60/rest/api/3/search/jql (HTTP 403). Add read:jira-work for reads or write:jira-work for edits; board ordering also needs the Jira Software board scopes listed in the connection guide."
