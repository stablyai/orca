import { defineFixture } from '@/component-fixtures/component-fixture'
import { TaskPageJiraErrorBanner } from './task-page-jira-error-banner'

// Why: the scope-mismatch error from jira-api-error.ts embeds the host and path, which has no break points.
const DETAILS =
  "Jira rejected this request's API token scopes at api.atlassian.com/ex/jira/0f3c6d2e-8a41-4b7e-9c55-2d1e7a9b4f60/rest/api/3/search/jql (HTTP 403). Add read:jira-work for reads or write:jira-work for edits; board ordering also needs the Jira Software board scopes listed in the connection guide."

export const longUrlError = defineFixture({
  width: 320,
  render: () => (
    <TaskPageJiraErrorBanner
      error={{
        title: "Couldn't load Jira issues. Try again in a moment.",
        details: DETAILS
      }}
      open
      onOpenChange={() => {}}
    />
  ),
  interact: (frame) => {
    const details = frame.querySelector('.font-mono')
    if (!(details instanceof HTMLElement)) {
      throw new Error('Jira error details did not render')
    }
    if (details.scrollWidth > details.clientWidth + 1) {
      throw new Error(
        `Jira error details overflow the banner: ${details.scrollWidth}/${details.clientWidth}px`
      )
    }
  }
})
