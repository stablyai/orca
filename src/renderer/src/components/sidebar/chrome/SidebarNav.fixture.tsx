import { defineFixture } from '../../../component-fixtures/component-fixture'
import SidebarNav from './SidebarNav'

export const searchShortcut = defineFixture({
  width: 220,
  render: () => (
    <div className="bg-worktree-sidebar">
      <SidebarNav />
    </div>
  ),
  interact: (frame) => frame.querySelector('button')?.focus()
})
