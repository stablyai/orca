import { createJiraCollectionReadActions } from './jira-collection-read-actions'
import { createJiraConnectionActions } from './jira-connection-actions'
import { createJiraIssuePatchAction } from './jira-issue-patch-action'
import { createJiraIssueReadActions } from './jira-issue-read-actions'
import type { JiraSliceGet, JiraSliceSet } from './jira-slice-contract'

export function createJiraActionsImpl(set: JiraSliceSet, get: JiraSliceGet) {
  return {
    ...createJiraConnectionActions(set, get),
    ...createJiraIssueReadActions(set, get),
    ...createJiraCollectionReadActions(set, get),
    ...createJiraIssuePatchAction(set)
  }
}

export type JiraActionsImpl = ReturnType<typeof createJiraActionsImpl>
