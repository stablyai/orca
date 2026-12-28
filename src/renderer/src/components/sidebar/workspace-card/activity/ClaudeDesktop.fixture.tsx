import { DesktopMoveDialog } from './DesktopMoveDialog'
import { projectDesktopTree } from './desktop-tree'
import { seedWorktreeAgentExpansionStateForTests } from './worktree-card-agents-expansion-state'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import WorktreeCardAgents from './WorktreeCardAgents'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'

const now = Date.now() - 120_000
const titles = ['Game workspace', 'World design', 'Water simulation', 'Audio mix', 'Release notes']
const tabs: Tab[] = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
  '33333333-3333-4333-8333-333333333333',
  '44444444-4444-4444-8444-444444444444',
  '55555555-5555-4555-8555-555555555555'
].map((entityId, index) => ({
  id: `desktop-tab-${index}`,
  entityId,
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  worktreeId: 'fixture-workspace',
  groupId: 'fixture-group',
  executionHostId: 'local',
  label: titles[index],
  customLabel: titles[index],
  color: null,
  sortOrder: index,
  createdAt: now
}))

const keys = tabs.map((tab) => chatPaneKey(tab.entityId))
const entries: AgentStatusEntry[] = keys.map((paneKey, index) => ({
  paneKey,
  worktreeId: 'fixture-workspace',
  agentType: 'claude',
  state: 'working',
  prompt: titles[index],
  updatedAt: now,
  stateStartedAt: now,
  stateHistory: []
}))
function fixture(grouped: boolean, organized = false) {
  return defineFixture({
    setup() {
      localStorage.setItem(
        'orca.desktopTree.v1:fixture-workspace',
        JSON.stringify({
          enabled: organized,
          items: organized
            ? [
                [keys[0], { section: 'Game design' }],
                [keys[1], { project: 'World design', detached: true }]
              ]
            : []
        })
      )
      const platform = window.api.platform.get()
      window.api.platform.get = () => ({ ...platform, platform: 'win32' })
      window.api.aiVault.desktopParents = async () => [
        [tabs[1].entityId, tabs[0].entityId],
        [tabs[2].entityId, tabs[1].entityId],
        [tabs[3].entityId, tabs[0].entityId]
      ]
      seedWorktreeAgentExpansionStateForTests('fixture-workspace', {
        compactRootListExpanded: true,
        expandedLineageParents: new Set(keys.slice(0, 2)),
        expandedIdleChildGroups: new Set()
      })
    },
    interact(frame) {
      if (grouped) {
        frame.querySelector<HTMLButtonElement>('button[aria-pressed="false"]')?.click()
      }
    },
    width: 380,
    store: {
      agentActivityDisplayMode: 'compact',
      unifiedTabsByWorktree: { 'fixture-workspace': tabs },
      agentStatusByPaneKey: acceptedAgentStatuses(entries.map((entry) => [entry.paneKey, entry]))
    },
    render: () => (
      <div className="flex flex-col gap-0.5 bg-sidebar p-2 text-sidebar-foreground">
        <WorktreeCardAgents newCardStyle worktreeId="fixture-workspace" />
      </div>
    )
  })
}
export const flat = defineFixture(fixture(false))
export const tree = defineFixture(fixture(true))

export const organized = defineFixture(fixture(true, true))
export const newProject = defineFixture({
  width: 600,
  setup() {
    window.api.aiVault.desktopForkPoints = async (_, ids) =>
      ids.map((sessionId) => ({
        sessionId,
        title: titles[tabs.findIndex((tab) => tab.entityId === sessionId)],
        throughItemId: 'example',
        version: 'v1'
      }))
  },
  render: () => (
    <div className="h-[420px] bg-sidebar">
      <DesktopMoveDialog
        move={{ kind: 'project', key: keys[0] }}
        workspace="fixture-workspace"
        layout={{ enabled: true, items: new Map() }}
        tree={projectDesktopTree(
          keys,
          tabs.slice(1).map((tab) => [tab.entityId, tabs[0].entityId])
        )}
        save={() => true}
        close={() => undefined}
        assign={() => undefined}
      />
    </div>
  )
})
