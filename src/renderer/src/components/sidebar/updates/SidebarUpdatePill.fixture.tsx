import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SidebarUpdatePill } from './SidebarUpdatePill'

export const appUpdateAvailable = defineFixture({
  width: 280,
  store: {
    updateStatus: { state: 'available', version: '1.5.0', changelog: null }
  },
  render: () => (
    <div className="bg-worktree-sidebar py-2">
      <SidebarUpdatePill />
    </div>
  ),
  interact: async (el) => {
    el.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')?.click()
  }
})

export const installRetryWaitsForCliUpdate = defineFixture({
  width: 280,
  store: {
    updateStatus: {
      state: 'error',
      version: '1.5.0',
      message: 'Could not install the update.',
      retryAction: 'install',
      userInitiated: true
    },
    agentCliUpdates: new Map([['', { updates: [], runs: { claude: { phase: 'running' } } }]])
  },
  render: () => (
    <div className="bg-worktree-sidebar py-2">
      <SidebarUpdatePill />
    </div>
  ),
  interact: async (el) => {
    el.querySelector<HTMLButtonElement>('[data-sidebar-update-pill] [data-slot="button"]')?.click()
  }
})
