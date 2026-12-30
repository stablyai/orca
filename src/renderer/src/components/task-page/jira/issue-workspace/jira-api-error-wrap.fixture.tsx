import { defineFixture } from '@/component-fixtures/component-fixture'
import { expectElementWraps } from '@/component-fixtures/expect-element-wraps'
import type { JiraIssue, JiraStatus } from '../../../../../../shared/jira/jira-types'
import { JiraBoardMoveDialog } from '../boards/task-page-jira-board-move-dialog'
import { JIRA_SCOPE_ERROR } from '../jira-scope-error-fixture'
import { JiraIssueTransitionControl } from './jira-issue-transition-control'
import { JiraIssueWorkspaceContent } from './jira-issue-workspace-content'

const status: JiraStatus = {
  id: '1',
  name: 'In Progress',
  categoryKey: 'indeterminate',
  categoryName: 'In Progress'
}

const issue: JiraIssue = {
  id: '100',
  key: 'PROJ-1',
  title: 'Ship the filter',
  url: 'https://example.atlassian.net/browse/PROJ-1',
  project: { id: 'p', key: 'PROJ', name: 'Project' },
  issueType: { id: 't', name: 'Task' },
  status,
  labels: [],
  updatedAt: '2026-12-13T00:00:00.000Z',
  createdAt: '2026-12-13T00:00:00.000Z'
}

function alertWithScopeError(): Element | undefined {
  return [...document.querySelectorAll('[role="alert"]')].find((candidate) =>
    candidate.textContent?.includes('api.atlassian.com/ex/jira/')
  )
}

export const transitionPopover = defineFixture({
  width: 360,
  render: () => (
    <JiraIssueTransitionControl
      issue={issue}
      issueScope={null}
      transitions={[]}
      loading={false}
      error={JIRA_SCOPE_ERROR}
      pending={false}
      onRetry={() => {}}
      onTransition={async () => ({ ok: true })}
    />
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.click()
    return expectElementWraps(alertWithScopeError, 'Jira status error')
  }
})

export const commentsPanel = defineFixture({
  width: 360,
  render: () => (
    <JiraIssueWorkspaceContent
      displayed={issue}
      imageTarget={{ kind: 'local' }}
      titleDraft={issue.title}
      setTitleDraft={() => {}}
      titleSaving={false}
      labelsDraft=""
      setLabelsDraft={() => {}}
      handleSaveTitle={() => {}}
      handleSaveLabels={() => {}}
      pendingFields={new Set()}
      comments={[]}
      commentsError={JIRA_SCOPE_ERROR}
      commentsLoading={false}
      retryComments={() => {}}
      onUse={() => {}}
      hasReachableBot={false}
      actionItems={[]}
    />
  ),
  interact: (frame) =>
    expectElementWraps(() => frame.querySelector('.bg-destructive\\/10'), 'Jira comment error')
})

export const boardMoveDialog = defineFixture({
  width: 480,
  render: () => (
    <JiraBoardMoveDialog
      prompt={{
        issue,
        destination: 'Done',
        transitions: [],
        selected: null,
        error: JIRA_SCOPE_ERROR,
        loading: false
      }}
      issueScope={null}
      pending={false}
      onClose={() => {}}
      onBack={() => {}}
      onChoose={() => {}}
      onSubmit={async () => false}
      onRetry={() => {}}
    />
  ),
  interact: () => expectElementWraps(alertWithScopeError, 'Jira board move error')
})
