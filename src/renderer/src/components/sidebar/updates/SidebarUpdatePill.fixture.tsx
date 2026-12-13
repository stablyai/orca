import { defineFixture } from '../../../component-fixtures/component-fixture'
import * as cliDef from '../../../../../shared/agent-launch/installation/agent-cli-update'
import { resetPillMemoryCache } from './sidebar-update-pill-model'
import { SidebarUpdatePill } from './SidebarUpdatePill'

const MANY = cliDef.AGENT_CLI_UPDATE_AGENTS.map((agent, i) => ({
  agent,
  installedVersion: '1',
  latestVersion: '2',
  command: `${agent} u`,
  runnable: i % 4 !== 0
}))

export const popoverManyClis = defineFixture({
  width: 280,
  setup: () => {
    window.localStorage.clear()
    resetPillMemoryCache()
  },
  store: {
    updateStatus: { state: 'available', version: '1.5.0', changelog: null },
    agentCliUpdates: new Map([
      ['', { updates: MANY, runs: {} }],
      ['r1', { updates: MANY.slice(0, 6), runs: {} }]
    ])
  },
  render: () => (
    <div className="bg-worktree-sidebar py-2">
      <SidebarUpdatePill session={null} onSessionChange={() => {}} onDismissed={() => {}} />
    </div>
  ),
  interact: async (el) => {
    el.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')?.click()
  }
})
