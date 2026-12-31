import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SidebarUpdatePill } from './SidebarUpdatePill'

export const downloadingWithCardMinimized = defineFixture({
  width: 280,
  store: {
    updateStatus: { state: 'downloading', version: '1.5.0', percent: 42 },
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
