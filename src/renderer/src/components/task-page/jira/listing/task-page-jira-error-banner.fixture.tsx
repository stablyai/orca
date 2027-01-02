import { defineFixture } from '@/component-fixtures/component-fixture'
import { expectElementWraps } from '@/component-fixtures/expect-element-wraps'
import { JIRA_SCOPE_ERROR } from '../jira-scope-error-fixture'
import { TaskPageJiraErrorBanner } from './task-page-jira-error-banner'

export const longUrlError = defineFixture({
  width: 320,
  render: () => (
    <TaskPageJiraErrorBanner
      error={{
        title: "Couldn't load Jira issues. Try again in a moment.",
        details: JIRA_SCOPE_ERROR,
        loginHint: null
      }}
      open
      onOpenChange={() => {}}
    />
  ),
  interact: (frame) =>
    expectElementWraps(() => frame.querySelector('.font-mono'), 'Jira error details')
})
