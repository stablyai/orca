// The Jira view controls with the card start action set to Workspace and to Chat.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { JiraStartMode } from './listing/jira-start-mode-storage'
import { TaskPageJiraViewControls } from './task-page-jira-view-controls'

function Controls({ startMode }: { startMode: JiraStartMode }): React.JSX.Element {
  return (
    <div className="bg-background p-3">
      <TaskPageJiraViewControls
        mode="board"
        onModeChange={() => {}}
        startMode={startMode}
        onStartModeChange={() => {}}
        currentSprint={false}
        onCurrentSprintChange={() => {}}
      />
    </div>
  )
}

export const startInWorkspace = defineFixture({
  width: 760,
  render: () => <Controls startMode="workspace" />
})

export const startInChat = defineFixture({
  width: 760,
  render: () => <Controls startMode="chat" />
})
