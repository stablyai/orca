import { defineFixture } from '../../../component-fixtures/component-fixture'
import SidebarNav from './SidebarNav'

export const searchShortcut = defineFixture({
  store: { keybindings: { 'worktree.palette': ['Mod+K', 'Mod+Alt+Shift+Y', 'Mod+Shift+P'] } },
  render: () => (
    <div className="w-[220px] bg-worktree-sidebar">
      <SidebarNav />
    </div>
  ),
  interact: (frame) => frame.querySelector('button')?.focus()
})
