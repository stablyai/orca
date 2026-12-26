import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { AgentTerminalDialog } from './AgentTerminalDialog'

const textOnlyCard: DashboardCard = {
  paneKey: 'pane-1',
  ptyId: null,
  agentType: 'codex',
  bucket: 'working',
  dotState: 'working',
  task: 'Review the dialog width',
  lastUserMessage:
    'The card popup stretches across the whole window when this remote session has no live terminal.',
  lastAgentMessage:
    'The last messages should wrap inside a normal dialog width instead of running edge to edge.',
  repoId: 'repo-1',
  worktreeId: 'worktree-1',
  tabId: 'tab-1',
  leafId: null,
  repoName: 'orca',
  worktreeName: 'fix-dialog-width',
  hostKind: 'remote',
  startedAt: 1,
  finishedAt: null,
  stateChangedAt: 1,
  unseen: false
}

function TextOnlyDialog({ card }: { card: DashboardCard }): React.JSX.Element {
  return (
    <div className="h-[420px] bg-background">
      <AgentTerminalDialog card={card} onOpenChange={() => {}} onReveal={() => {}} />
    </div>
  )
}

export const textOnly = defineFixture({
  width: 1100,
  render: () => <TextOnlyDialog card={textOnlyCard} />
})

export const longWorktreeName = defineFixture({
  width: 1100,
  render: () => (
    <TextOnlyDialog
      card={{
        ...textOnlyCard,
        worktreeName: 'fix-agent-dashboard-card-popup-width-for-remote-sessions-without-preview'
      }}
    />
  )
})
