import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { FixtureCodeBackdrop } from '../../../component-fixtures/FixtureCodeBackdrop'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { SortableTabContextMenu } from './SortableTabContextMenu'

const noop = (): void => {}

export const open = defineFixture({
  width: 360,
  store: { worktreesByRepo: { 'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1' })] } },
  render: () => (
    <div className="relative h-[420px] overflow-hidden bg-background">
      <FixtureCodeBackdrop />
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button>Tab</button>
        </ContextMenuTrigger>
        <SortableTabContextMenu
          open
          tab={{ id: 'tab-1', worktreeId: 'wt-1', color: null }}
          unifiedTabId="tab-1"
          groupId="group-1"
          isActive
          tabCount={3}
          hasTabsToRight
          hasTabsToLeft={false}
          isPinned={false}
          onActivate={noop}
          onClose={noop}
          onCloseOthers={noop}
          onCloseToRight={noop}
          onCloseToLeft={noop}
          onRenameOpen={noop}
          onSetTabColor={noop}
          onTogglePin={noop}
        />
      </ContextMenu>
    </div>
  ),
  interact: (frame) => {
    frame
      .querySelector('button')
      ?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 16, clientY: 8 }))
  }
})
