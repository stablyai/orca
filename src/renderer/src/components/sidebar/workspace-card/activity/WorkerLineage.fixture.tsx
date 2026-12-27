import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import WorktreeCardAgents from './WorktreeCardAgents'
import { WorkerHostChip } from '@/components/sidebar/workspace-card/activity/WorkerHostChip'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

const now = 1_792_983_600_000
const tabs: Tab[] = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222'
].map((entityId, index) => ({
  id: index === 0 ? 'reserved-chat-tab' : 'worker-chat-tab:history-1',
  entityId,
  contentType: 'agent-session',
  agentSessionAgent: 'codex',
  worktreeId: 'fixture-workspace',
  groupId: 'fixture-group',
  executionHostId: 'local',
  label: 'Chat',
  customLabel: null,
  color: null,
  sortOrder: index,
  createdAt: now
}))
const [parent, child] = tabs.map((tab) => chatPaneKey(tab.entityId))
const entries: AgentStatusEntry[] = [parent, child].map((paneKey, index) => ({
  paneKey,
  worktreeId: 'fixture-workspace',
  agentType: 'codex',
  state: 'working',
  prompt: index === 0 ? 'Coordinate the release checks' : 'Verify the worker result',
  updatedAt: now,
  stateStartedAt: now,
  stateHistory: [],
  ...(index === 1
    ? { orchestration: { taskId: 'task', dispatchId: 'dispatch', parentPaneKey: parent } }
    : {})
}))
export const nestedChatWorker = defineFixture({
  width: 380,
  store: {
    agentActivityDisplayMode: 'compact',
    unifiedTabsByWorktree: { 'fixture-workspace': tabs },
    agentStatusByPaneKey: acceptedAgentStatuses(entries.map((entry) => [entry.paneKey, entry]))
  },
  render: () => (
    <div className="flex flex-col gap-0.5 bg-sidebar p-2 text-sidebar-foreground">
      <WorktreeCardAgents worktreeId="fixture-workspace" />
    </div>
  )
})

// Made-up pod host: fixtures never show a real machine's name.
const podTabs: Tab[] = tabs.map((tab) => ({ ...tab, executionHostId: 'runtime:pod-1' }))
export const workerHostChip = defineFixture({
  width: 380,
  store: {
    agentActivityDisplayMode: 'compact',
    runtimeEnvironments: [
      {
        id: 'pod-1',
        name: 'pool-light-7f3c',
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: null,
        runtimeId: 'pod-1',
        preferredEndpointId: 'pod',
        endpoints: []
      }
    ],
    unifiedTabsByWorktree: { 'fixture-workspace': podTabs },
    agentStatusByPaneKey: acceptedAgentStatuses(entries.map((entry) => [entry.paneKey, entry]))
  },
  render: () => (
    <div className="flex flex-col gap-0.5 bg-sidebar p-2 text-sidebar-foreground">
      <div className="flex items-center gap-1 text-[13px]">
        <span>Verify the worker result</span>
        <WorkerHostChip worktreeId="fixture-workspace" />
      </div>
      <WorktreeCardAgents worktreeId="fixture-workspace" />
    </div>
  )
})

const localTabs: Tab[] = tabs.map((tab) => ({ ...tab, executionHostId: 'local' }))
function localWorkerHostChip(width: number) {
  return defineFixture({
    width,
    store: {
      agentActivityDisplayMode: 'compact',
      unifiedTabsByWorktree: { 'fixture-workspace': localTabs },
      agentStatusByPaneKey: acceptedAgentStatuses(entries.map((entry) => [entry.paneKey, entry]))
    },
    render: () => (
      <div className="flex min-w-0 flex-col gap-0.5 bg-sidebar p-2 text-sidebar-foreground">
        <div className="flex min-w-0 items-center gap-1 text-[13px]">
          <span className="min-w-0 truncate">Verify the worker result</span>
          <WorkerHostChip worktreeId="fixture-workspace" />
        </div>
      </div>
    )
  })
}
export const localWorkerHostChipWide = localWorkerHostChip(380)
export const localWorkerHostChipNarrow = localWorkerHostChip(190)
