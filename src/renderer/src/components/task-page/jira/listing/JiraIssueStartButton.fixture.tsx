// The icon start button on a Jira card in each start mode, with and without a selected workspace.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { JiraIssue } from '../../../../../../shared/jira/jira-types'
import { JiraIssueStartButton } from './JiraIssueStartButton'
import type { JiraStartMode } from './jira-start-mode-storage'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the button reads only the key, title and url.
const issue = {
  key: 'DEMO-12',
  title: 'Retry the sync after a timeout',
  url: 'https://example.atlassian.net/browse/DEMO-12'
} as JiraIssue

function Button({ startMode }: { startMode: JiraStartMode }): React.JSX.Element {
  return (
    <div className="flex items-center gap-2 bg-background p-4">
      <span className="text-sm text-foreground">{issue.key}</span>
      <JiraIssueStartButton issue={issue} startMode={startMode} onStartWorkspace={() => {}} />
    </div>
  )
}

export const workspace = defineFixture({
  width: 240,
  render: () => <Button startMode="workspace" />
})

export const chat = defineFixture({
  width: 240,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Button startMode="chat" />
})

export const chatNoWorkspace = defineFixture({
  width: 240,
  store: { activeWorktreeId: null },
  render: () => <Button startMode="chat" />
})
