import { createJiraCollectionReadActions } from './jira-collection-read-actions'
import { createJiraConnectionActions } from './jira-connection-actions'
import { createJiraIssueReadActions } from './jira-issue-read-actions'
import type { AppStoreGet, AppStoreSet } from '../../types'

// Promise-only Jira actions; jira.ts loads this chunk on first call instead of at boot.
export function createJiraAsyncActions(set: AppStoreSet, get: AppStoreGet) {
  return {
    ...createJiraConnectionActions(set, get),
    ...createJiraIssueReadActions(set, get),
    ...createJiraCollectionReadActions(set, get)
  }
}
