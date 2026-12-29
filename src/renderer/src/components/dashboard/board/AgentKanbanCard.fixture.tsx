import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { DashboardCard } from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import { AgentKanbanCard } from './AgentKanbanCard'

const completed: DashboardCard = {
  paneKey: 'completed',
  ptyId: null,
  agentType: 'codex',
  bucket: 'idle',
  dotState: 'done',
  task: 'Review status indicators',
  repoId: 'repo',
  worktreeId: 'workspace',
  tabId: 'tab',
  leafId: null,
  repoName: 'orca',
  worktreeName: 'Read completion',
  hostKind: 'remote',
  startedAt: 1,
  finishedAt: 60_000,
  stateChangedAt: 60_000,
  unseen: false
}

export const completionStates = defineFixture({
  width: 320,
  render: () => (
    <div className="flex flex-col gap-2">
      {(
        [
          completed,
          {
            ...completed,
            paneKey: 'unread',
            worktreeName: 'Unread completion',
            bucket: 'done',
            unseen: true
          },
          { ...completed, paneKey: 'idle', worktreeName: 'Idle agent', dotState: 'idle' },
          {
            ...completed,
            paneKey: 'stopped',
            worktreeName: 'Stopped agent',
            verdict: 'interrupted'
          },
          { ...completed, paneKey: 'failed', worktreeName: 'Failed agent', verdict: 'failed' }
        ] satisfies DashboardCard[]
      ).map((card) => (
        <AgentKanbanCard
          key={card.paneKey}
          card={card}
          now={120_000}
          subagentsOpen={false}
          onToggleSubagents={() => {}}
          onOpenTerminal={() => {}}
        />
      ))}
    </div>
  )
})
