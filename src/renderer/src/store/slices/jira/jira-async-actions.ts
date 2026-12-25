import { createJiraCollectionReadActions } from './jira-collection-read-actions'
import { createJiraConnectionActions } from './jira-connection-actions'
import { createJiraIssueReadActions } from './jira-issue-read-actions'
import type { JiraSliceGet, JiraSliceSet } from './jira-slice-contract'

// Promise-only Jira actions; jira.ts loads this chunk on first call instead of at boot.
export function createJiraAsyncActions(set: JiraSliceSet, get: JiraSliceGet) {
  return {
    ...createJiraConnectionActions(set, get),
    ...createJiraIssueReadActions(set, get),
    ...createJiraCollectionReadActions(set, get)
  }
}
