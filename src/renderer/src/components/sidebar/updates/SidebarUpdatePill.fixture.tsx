import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SidebarUpdatePill } from './SidebarUpdatePill'

export const readyManualWithCardMinimized = defineFixture({
  width: 280,
  store: {
    updateStatus: {
      state: 'error',
      message: 'Quit Orca. Reopen after installation.',
      version: '1.5.0',
      installOnQuit: true
    },
    updateCardCollapsed: true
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
