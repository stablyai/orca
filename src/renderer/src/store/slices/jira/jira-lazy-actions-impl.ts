import { createJiraCollectionReadActions } from './jira-collection-read-actions'
import { createJiraConnectionActions } from './jira-connection-actions'
import { createJiraIssuePatchAction } from './jira-issue-patch-action'
import { createJiraIssueReadActions } from './jira-issue-read-actions'
import type { JiraSlice, JiraSliceGet, JiraSliceSet } from './jira-slice-contract'

export type JiraLazyActions = Pick<
  JiraSlice,
  | 'checkJiraConnection'
  | 'readJiraStatus'
  | 'lookupJiraIssueSummary'
  | 'connectJira'
  | 'testJiraConnection'
  | 'selectJiraSite'
  | 'disconnectJira'
  | 'fetchJiraIssue'
  | 'searchJiraIssues'
  | 'listJiraIssues'
  | 'patchJiraIssue'
>

export function createJiraLazyActions(set: JiraSliceSet, get: JiraSliceGet): JiraLazyActions {
  return {
    ...createJiraConnectionActions(set, get),
    ...createJiraIssueReadActions(set, get),
    ...createJiraCollectionReadActions(set, get),
    ...createJiraIssuePatchAction(set)
  }
}
